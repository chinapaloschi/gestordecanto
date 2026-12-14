import React, { useState, useRef } from 'react';
import { ref as stRef, uploadBytesResumable, getDownloadURL } from 'firebase/storage';
import { doc, updateDoc } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { storage } from '../firebaseStorage.js';
import { formatMoneyAr } from '../utils/money.js';
import { waitForAuthReady } from '../utils/authHelpers.js';
import { BANK_INFO, copyToClipboard } from './PublicPortalComponents.jsx';
import { __uploadReceiptInline__PATCH__ } from '../utils/authHelpers.js';
import { resizeImageFile } from '../utils/imageResize.js';
import { Toast } from './Toast.jsx';
import { surchargePct, surchargeDay } from '../utils/businessRules.js';
export function MinimalReceiptUpload({ appId, student, totalHoy, aplicaRecargo, onRecalculate, receipts = [], variant = 'classic', title = '', debtItems = [], chip = null, onUploaded = null }) {
  const [file, setFile] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [toast, setToast] = React.useState(null);
  const fileInputRef = React.useRef(null);

  const notify = (text, kind = 'success') => {
    setToast({ text, kind });
    setTimeout(() => setToast(null), 2500);
  };

  const thisMonth = `${new Date().getFullYear()}-${String(new Date().getMonth()+1).padStart(2,'0')}`;
  const thisMonthReceipt = receipts.find(r => {
    const d = r.createdAt?.toDate ? r.createdAt.toDate() : r.createdAt ? new Date(r.createdAt) : null;
    if (!d) return false;
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}` === thisMonth;
  });
  const receiptStatus = thisMonthReceipt?.status || null;
  const isAlreadyPending = receiptStatus === 'pending';
  const isRejected = receiptStatus === 'rejected';
  // Este componente sólo se monta cuando el padre ya calculó totalHoy > 0
  // (deuda real, a partir de los ítems sin pagar en Firestore) -- por eso NO
  // hay que volver a esconder el formulario acá con un "ya está aprobado
  // este mes": si el alumno pagó una cuota a principios de mes y Sandra le
  // generó un abono nuevo más tarde en el mismo mes (como pasó con Javier),
  // "thisMonthReceipt" encuentra el comprobante VIEJO ya aprobado y
  // escondía el formulario para la deuda NUEVA -- el alumno veía "Cuota
  // pendiente" arriba pero no tenía forma de mandar el comprobante.
  // aplicaRecargo viene del padre (misma lógica centralizada en
  // utils/lateSurcharge.js que decide el cartel "Cuota vencida"/"Cuota
  // pendiente") — antes este componente reimplementaba su propia versión
  // simplificada ("¿es día 9+?") que ignoraba si la deuda era del mes
  // actual, mostrando "+10% recargo" incluso sobre saldo atrasado de un mes
  // anterior sin recargo real.

  const fmtAr = (n) => new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 }).format(n || 0);

  const handleCopy = () => {
    copyToClipboard(BANK_INFO.alias, "Alias copiado");
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const onPick = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const okTypes = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
    if (!okTypes.includes(f.type)) { notify("Formato no soportado. Subí PDF o imagen (PNG/JPG/WebP).", "error"); e.target.value = ""; return; }
    if (f.size > 15 * 1024 * 1024) { notify("El archivo supera 15MB.", "error"); e.target.value = ""; return; }
    setFile(f);
  };

  const doUpload = async () => {
    if (!file) return;
    setBusy(true);
    try {
      await waitForAuthReady();
      const { url, path, filename } = await __uploadReceiptInline__PATCH__({ appId, studentId: student.id, file });
      const submitReceipt = httpsCallable(getFunctions(), 'submitReceipt');
      await submitReceipt({ appId, studentId: student.id, storagePath: path, url, filename });
      notify("¡Comprobante enviado! Sandra lo revisará pronto.");
      try { onUploaded && onUploaded(); } catch {}
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (e) {
      notify(`Error al guardar: ${e.message}`, "error");
    } finally {
      setBusy(false);
    }
  };

  // ── Diseño nuevo del portal (mismo envío, misma validación; solo cambia la vista) ──
  const [showDetail, setShowDetail] = React.useState(false);
  if (variant === 'v2') {
    const now = new Date();
    const dueChip = chip ? chip : aplicaRecargo
      ? { text: `Con recargo +${surchargePct()}%`, cls: 'bg-red-100 text-red-800' }
      : { text: `Sin recargo hasta el ${Math.max(surchargeDay() - 1, 1)}/${now.getMonth() + 1}`, cls: 'bg-amber-100 text-amber-900' };
    return (
      <div className="bg-white rounded-3xl border border-gray-100 p-4">
        <Toast open={!!toast} kind={toast?.kind}>{toast?.text}</Toast>
        <input ref={fileInputRef} type="file" accept=".pdf,image/*" onChange={onPick} className="hidden" id="receipt-upload" />
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] text-gray-500 first-letter:uppercase">{title || 'Tu cuota'}</span>
          <span className={`text-[11px] font-semibold px-2.5 py-1 rounded-full whitespace-nowrap ${dueChip.cls}`}>{dueChip.text}</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 mt-0.5">
          <span className="text-[32px] font-semibold text-gray-900 tabular-nums leading-tight">{totalHoy == null ? '—' : `$ ${fmtAr(totalHoy)}`}</span>
          {debtItems.length > 0 && (
            <button type="button" onClick={() => setShowDetail(v => !v)} className="text-xs font-semibold text-[#993556]">
              {showDetail ? 'Ocultar' : 'Ver detalle'}
            </button>
          )}
        </div>
        {showDetail && debtItems.length > 0 && (
          <div className="mt-2 rounded-2xl bg-[#faf7f5] px-3 py-2 space-y-1">
            {debtItems.map((it, i) => (
              <div key={i} className="flex items-center justify-between text-xs text-gray-600">
                <span>{it.label}</span><span className="font-semibold tabular-nums">$ {fmtAr(it.amount)}</span>
              </div>
            ))}
          </div>
        )}

        {isAlreadyPending && (
          <div className="mt-3 flex items-center gap-2.5 p-3 bg-amber-50 rounded-2xl">
            <span className="text-lg">🕐</span>
            <p className="text-xs text-amber-900"><b>Comprobante en revisión.</b> Sandra lo revisa y te avisa.</p>
          </div>
        )}
        {isRejected && (
          <div className="mt-3 p-3 bg-red-50 rounded-2xl text-xs text-red-800">
            <b>Comprobante rechazado.</b>{thisMonthReceipt?.rejectionNote ? ` ${thisMonthReceipt.rejectionNote}` : ''} Podés enviar uno nuevo abajo.
          </div>
        )}

        {/* 1. Alias */}
        <div className="flex gap-2.5 mt-4">
          <span className="w-6 h-6 rounded-full bg-rose-50 text-[#72243E] text-xs font-semibold flex items-center justify-center flex-shrink-0">1</span>
          <div className="flex-1 min-w-0">
            <p className="text-xs text-gray-500">Transferí al alias</p>
            <button type="button" onClick={handleCopy}
              className="mt-1 w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[#faf7f5] active:bg-rose-50 transition">
              <span className="font-mono text-sm text-gray-900 truncate">{BANK_INFO.alias}</span>
              <span className={`text-xs font-semibold ${copied ? 'text-green-700' : 'text-[#993556]'}`}>{copied ? 'Copiado' : 'Copiar'}</span>
            </button>
          </div>
        </div>

        {/* 2. Comprobante */}
        <div className="flex gap-2.5 mt-3">
          <span className={`w-6 h-6 rounded-full text-xs font-semibold flex items-center justify-center flex-shrink-0 ${file ? 'bg-green-100 text-green-800' : 'bg-rose-50 text-[#72243E]'}`}>{file ? '✓' : '2'}</span>
          <div className="flex-1 min-w-0">
            <p className="text-xs text-gray-500">Subí el comprobante</p>
            {!file ? (
              <label htmlFor="receipt-upload"
                className="mt-1 flex items-center justify-center gap-2 w-full py-3 rounded-xl border border-dashed border-gray-300 text-sm text-gray-600 cursor-pointer active:bg-gray-50">
                📎 Elegir foto o PDF
              </label>
            ) : (
              <div className="mt-1 flex items-center gap-2 px-3 py-2.5 rounded-xl border border-green-200 bg-green-50">
                <span className="flex-1 min-w-0 text-sm text-gray-900 truncate">{file.name}</span>
                <button type="button" onClick={() => { setFile(null); if (fileInputRef.current) fileInputRef.current.value = ""; }}
                  className="text-xs font-semibold text-gray-500">Cambiar</button>
              </div>
            )}
          </div>
        </div>

        <button type="button" disabled={!file || busy || isAlreadyPending} onClick={doUpload}
          className="mt-4 w-full py-3.5 rounded-2xl font-semibold text-sm text-white bg-[#993556] disabled:bg-rose-200 transition active:scale-[0.98]">
          {busy ? 'Enviando…' : isAlreadyPending ? 'Ya enviaste el comprobante de este mes' : 'Enviar comprobante'}
        </button>
        <p className="text-[11px] text-gray-400 text-center mt-2">PDF o imagen, hasta 15 MB</p>
      </div>
    );
  }

  return (
    <div className="px-4 py-4 space-y-4">
      <Toast open={!!toast} kind={toast?.kind}>{toast?.text}</Toast>

      {/* Banner estado */}
      {isAlreadyPending && (
        <div className="flex items-center gap-3 p-3 bg-amber-50 border border-amber-200 rounded-xl">
          <span className="text-xl flex-shrink-0">🕐</span>
          <div><p className="font-bold text-amber-800 text-sm">En revisión</p><p className="text-xs text-amber-600">Sandra revisará tu comprobante pronto.</p></div>
        </div>
      )}
      {isRejected && (
        <div className="flex items-center gap-3 p-3 bg-red-50 border border-red-200 rounded-xl">
          <span className="text-xl flex-shrink-0">❌</span>
          <div>
            <p className="font-bold text-red-800 text-sm">Comprobante rechazado</p>
            {thisMonthReceipt?.rejectionNote && <p className="text-xs text-red-700 mt-0.5">{thisMonthReceipt.rejectionNote}</p>}
            <p className="text-xs text-red-500 mt-1">Podés enviar uno nuevo abajo.</p>
          </div>
        </div>
      )}

      <>
        {/* Paso 1 — monto */}
        <div>
          <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-2">① Cuánto transferir</p>
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-4xl font-black text-gray-900">
              {totalHoy == null ? "—" : `$ ${fmtAr(totalHoy)}`}
            </span>
            {aplicaRecargo && (
              <span className="text-xs font-bold text-red-600 bg-red-50 border border-red-200 px-2 py-0.5 rounded-full">+{surchargePct()}% recargo</span>
            )}
          </div>
        </div>

        {/* Alias */}
        <div>
          <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-2">Alias CBU / CVU</p>
          <button type="button" onClick={handleCopy}
            className="w-full flex items-center justify-between px-4 py-3 bg-gray-50 hover:bg-rose-50 active:bg-rose-100 border border-gray-200 hover:border-rose-300 rounded-xl transition-all group">
            <span className="font-mono font-bold text-gray-800 text-sm">{BANK_INFO.alias}</span>
            <div className={`flex items-center gap-1.5 text-xs font-bold transition-colors ${copied ? 'text-green-600' : 'text-rose-500 group-hover:text-rose-700'}`}>
              {copied ? (
                <><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7"/></svg>¡Copiado!</>
              ) : (
                <><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>Copiar</>
              )}
            </div>
          </button>
        </div>

        {/* Paso 2 — comprobante */}
        <div>
          <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-2">② Adjuntá el comprobante</p>
          <input ref={fileInputRef} type="file" accept=".pdf,image/*" onChange={onPick} className="hidden" id="receipt-upload" />

          {!file ? (
            <label htmlFor="receipt-upload"
              className="flex items-center justify-center gap-3 w-full py-4 rounded-xl border-2 border-dashed border-gray-200 hover:border-rose-300 hover:bg-rose-50 bg-gray-50 cursor-pointer transition-all">
              <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
              <div className="text-left">
                <p className="text-sm font-semibold text-gray-700">Seleccionar archivo</p>
                <p className="text-xs text-gray-400">PDF, imagen — máx 15 MB</p>
              </div>
            </label>
          ) : (
            <div className="flex items-center gap-3 px-4 py-3 bg-rose-50 border border-rose-200 rounded-xl">
              <svg className="w-5 h-5 text-rose-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-gray-900 truncate">{file.name}</p>
                <p className="text-xs text-gray-500">{(file.size / 1024).toFixed(0)} KB</p>
              </div>
              <button type="button" onClick={() => { setFile(null); if (fileInputRef.current) fileInputRef.current.value = ""; }}
                className="w-7 h-7 flex items-center justify-center rounded-full bg-white border border-rose-200 text-rose-400 hover:text-rose-600 flex-shrink-0 text-sm font-bold">
                ✕
              </button>
            </div>
          )}
        </div>

        {/* Botón enviar */}
        <button type="button" disabled={!file || busy || isAlreadyPending} onClick={doUpload}
          className="w-full py-3.5 rounded-xl font-bold text-sm text-white bg-rose-600 hover:bg-rose-700 active:bg-rose-800 disabled:opacity-40 transition-all active:scale-[0.98] flex items-center justify-center gap-2 shadow-sm">
          {busy ? (
            <><svg className="w-4 h-4 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>Enviando...</>
          ) : isAlreadyPending ? 'Comprobante ya enviado este mes' : (
            <><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"/></svg>Enviar comprobante</>
          )}
        </button>
      </>
    </div>
  );
}

export function ProfilePictureUploader({ db, appId, student, setStudent, size = 'lg', ringClassName = '' }) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const fileInputRef = useRef(null);

  const handleFileSelect = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setError('Por favor, seleccioná un archivo de imagen.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) { // Límite de 5MB
      setError('La imagen es muy grande (máx 5MB).');
      return;
    }
    setError('');
    handleUpload(file);
  };

  const handleUpload = async (file) => {
    setUploading(true);
    try {
      const resized = await resizeImageFile(file, { maxDim: 480, quality: 0.85 }).catch(() => file);
      const storagePath = `students/${student.id}/profilePicture.jpg`;
      const storageRef = stRef(storage, storagePath);
      await uploadBytesResumable(storageRef, resized);
      const downloadURL = await getDownloadURL(storageRef);

      const studentDocRef = doc(db, `artifacts/${appId}/students`, student.id);
      await updateDoc(studentDocRef, { photoURL: downloadURL });

      setStudent(prevStudent => ({ ...prevStudent, photoURL: downloadURL }));

    } catch (err) {
      console.error("Error al subir la foto:", err);
      setError('No se pudo subir la imagen.');
    } finally {
      setUploading(false);
    }
  };

  const triggerFileSelect = () => {
    fileInputRef.current?.click();
  };

  // Preparamos la URL del avatar de fallback
  const fallbackAvatarUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(student.fullName || student.name || 'SP')}&background=fecdd3&color=9f1239&bold=true`;

  const isSm = size === 'sm';
  const avatarClass = isSm ? 'h-16 w-16' : 'h-20 w-20 sm:h-32 sm:w-32';

  return (
    <div className={isSm ? 'flex-shrink-0' : 'flex flex-col items-center gap-2 sm:mt-4'}>
      <input
        type="file"
        accept="image/*"
        ref={fileInputRef}
        onChange={handleFileSelect}
        className="hidden"
      />
      <button
        onClick={triggerFileSelect}
        className={`relative ${avatarClass} rounded-full group bg-gray-200 flex-shrink-0 ${ringClassName}`}
        title="Cambiar foto de perfil"
        disabled={uploading}
      >
        <img
            src={student.photoURL || fallbackAvatarUrl}
            alt="Perfil"
            className="h-full w-full rounded-full object-cover object-top"
            // Si la URL de la foto falla, carga el avatar de fallback
            onError={(e) => { if (e.target.src !== fallbackAvatarUrl) e.target.src = fallbackAvatarUrl; }}
        />
        <div className="absolute inset-0 bg-black bg-opacity-0 group-hover:bg-opacity-50 rounded-full flex items-center justify-center transition-opacity">
          {!uploading && !isSm && <span className="text-white text-xs font-bold opacity-0 group-hover:opacity-100">Cambiar</span>}
          {uploading && <div className={`${isSm ? 'w-4 h-4 border-2' : 'w-6 h-6 border-2'} border-white border-t-transparent rounded-full animate-spin`}></div>}
        </div>
      </button>
      {error && <p className={`text-red-600 ${isSm ? 'text-[10px] mt-1' : 'text-xs'}`}>{error}</p>}
    </div>
  );
}

// ▼▼▼ PEGA ESTE NUEVO COMPONENTE EN TU App.jsx ▼▼▼
