// Videos y fotos de la muestra para cada alumno.
//
// Independiente de las entradas / QR / escaneo: no lee ni escribe nada de
// events/{id}/tickets ni studentTickets. Usa:
//   artifacts/{appId}/eventMedia/{eventId}                 -> publicado, fotos grupales, "disponible hasta"
//   artifacts/{appId}/studentMedia/{studentId}/items/{eventId} -> video y fotos de ese alumno
//   Storage: artifacts/{appId}/muestras/{eventId}/{studentId|grupo}/...
import React from 'react';
import { collection as fsCollection, doc, getDoc, onSnapshot, setDoc, updateDoc, serverTimestamp, arrayUnion, arrayRemove, deleteField, increment } from 'firebase/firestore';
import { ref as stRef, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { storage } from '../firebaseConfig.js';
import { Modal, ModalHeader } from './Modal.jsx';
import { appConfirm } from '../utils/dialogs.js';
import { getLocalToday } from '../utils/dateHelpers.js';

export const mediaItemPath = (appId, studentId, eventId) => `artifacts/${appId}/studentMedia/${studentId}/items/${eventId}`;
export const mediaMetaPath = (appId, eventId) => `artifacts/${appId}/eventMedia/${eventId}`;

// ---------- utilidades ----------
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const tokens = (s) => norm(s).replace(/\.[a-z0-9]{2,5}$/, '').split(/[^a-z0-9]+/).filter(t => t.length >= 2 && !/^\d+$/.test(t));

// "Perez Juan.mp4", "juan_perez_final2.mov", "PÉREZ, Juan (1).jpg" -> Juan Pérez.
// Pide al menos 2 palabras del nombre (o la única que tenga); si hay empate
// entre dos alumnos, no adivina: queda para asignar a mano.
export const matchParticipant = (fileName, people) => {
  const F = new Set(tokens(fileName));
  let best = null, bestScore = 0, tie = false;
  for (const p of people) {
    const P = tokens(p.name);
    if (!P.length) continue;
    const hit = P.filter(t => F.has(t)).length;
    if (hit < Math.min(2, P.length)) continue;
    const score = hit + hit / P.length;
    if (score > bestScore) { best = p; bestScore = score; tie = false; }
    else if (score === bestScore) tie = true;
  }
  return tie ? null : best;
};

const VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i;
const PHOTO_EXT = /\.(jpe?g|png|webp|heic|heif)$/i;
const kindOf = (file) => {
  const t = file?.type || '';
  if (t.startsWith('video/') || VIDEO_EXT.test(file?.name || '')) return 'video';
  if (t.startsWith('image/') || PHOTO_EXT.test(file?.name || '')) return 'photo';
  return null;
};
const guessType = (name = '') => {
  const n = name.toLowerCase();
  if (/\.(mp4|m4v)$/.test(n)) return 'video/mp4';
  if (n.endsWith('.mov')) return 'video/quicktime';
  if (n.endsWith('.webm')) return 'video/webm';
  if (/\.jpe?g$/.test(n)) return 'image/jpeg';
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.webp')) return 'image/webp';
  if (/\.hei[cf]$/.test(n)) return 'image/heic';
  return 'application/octet-stream';
};
const fmtSize = (b) => {
  const n = Number(b) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
};
const fmtDate = (ymd) => { const [y, m, d] = String(ymd || '').split('-'); return d ? `${d}/${m}/${y}` : (ymd || ''); };
const initials = (name = '') => { const p = name.trim().split(/\s+/); return ((p[0]?.[0] || '') + (p[1]?.[0] || '')).toUpperCase() || '?'; };

const uploadFile = (path, file, onProgress) => new Promise((resolve, reject) => {
  const task = uploadBytesResumable(stRef(storage, path), file, {
    contentType: file.type || guessType(file.name),
    cacheControl: 'public, max-age=31536000',
  });
  task.on('state_changed',
    (s) => onProgress(s.totalBytes ? s.bytesTransferred / s.totalBytes : 0),
    reject,
    async () => { try { resolve(await getDownloadURL(task.snapshot.ref)); } catch (e) { reject(e); } });
});

// =====================================================================
// ADMIN: pestaña "Videos y fotos" de la muestra
// =====================================================================
export const MuestraMediaModal = ({ isOpen, onClose, db, appId, event, showMessage }) => {
  const eventId = event?.id;
  const eventTitle = event?.title || 'Muestra';
  const eventDate = event?.date || '';
  const say = (t, k = 'success') => { try { showMessage && showMessage(t, k); } catch {} };

  const people = React.useMemo(() => (Array.isArray(event?.participants) ? event.participants : [])
    .filter(p => !p?.isExternal && (p?.id || p?.studentId))
    .map(p => ({ id: p.id || p.studentId, name: p.name || p.studentName || 'Sin nombre' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' })), [event]);
  const peopleKey = people.map(p => p.id).join(',');

  const [meta, setMeta] = React.useState({});
  const [items, setItems] = React.useState({});
  const [queue, setQueue] = React.useState([]);
  const [expanded, setExpanded] = React.useState(null);
  const [dragOver, setDragOver] = React.useState(false);
  const [publishing, setPublishing] = React.useState(false);
  const fileRef = React.useRef(null);
  const groupRef = React.useRef(null);
  const runningRef = React.useRef(false);
  const itemsRef = React.useRef({});
  itemsRef.current = items;

  React.useEffect(() => {
    if (!isOpen || !db || !appId || !eventId) return;
    return onSnapshot(doc(db, mediaMetaPath(appId, eventId)),
      (s) => setMeta(s.exists() ? s.data() : {}), (e) => console.error('eventMedia', e));
  }, [isOpen, db, appId, eventId]);

  React.useEffect(() => {
    if (!isOpen || !db || !appId || !eventId) return;
    const unsubs = people.map(p => onSnapshot(doc(db, mediaItemPath(appId, p.id, eventId)),
      (s) => setItems(prev => ({ ...prev, [p.id]: s.exists() ? s.data() : null })),
      (e) => console.error('studentMedia', e)));
    return () => unsubs.forEach(u => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, db, appId, eventId, peopleKey]);

  const addFiles = (fileList, forceGroup = false) => {
    const arr = Array.from(fileList || []);
    if (!arr.length) return;
    const now = Date.now();
    const next = arr.map((file, i) => {
      const kind = kindOf(file);
      let target = '';
      if (kind && forceGroup && kind === 'photo') target = 'grupo';
      else if (kind) {
        const m = matchParticipant(file.name, people);
        if (m) target = m.id;
        else if (kind === 'photo' && /grup|todos|elenco/i.test(file.name)) target = 'grupo';
      }
      return { key: `${now}_${i}_${file.name}`, file, kind, target, status: kind ? 'pending' : 'invalid', progress: 0, error: '' };
    });
    setQueue(q => [...q, ...next]);
  };

  // Sube de a un archivo por vez (los videos pesan; en paralelo se traba la conexión).
  React.useEffect(() => {
    if (runningRef.current) return;
    const job = queue.find(j => j.status === 'pending' && j.target);
    if (!job || !db || !appId || !eventId) return;
    runningRef.current = true;
    const setJob = (patch) => setQueue(q => q.map(j => (j.key === job.key ? { ...j, ...patch } : j)));
    (async () => {
      setJob({ status: 'uploading', progress: 0 });
      try {
        const safe = job.file.name.replace(/[^\w.\-]+/g, '_');
        const path = `artifacts/${appId}/muestras/${eventId}/${job.target}/${Date.now()}_${safe}`;
        const url = await uploadFile(path, job.file, (p) => setJob({ progress: p }));
        const entry = { url, path, name: job.file.name, size: job.file.size, type: job.file.type || guessType(job.file.name), uploadedAt: Date.now() };
        const metaRef = doc(db, mediaMetaPath(appId, eventId));
        await setDoc(metaRef, { eventId, eventTitle, eventDate, updatedAt: serverTimestamp() }, { merge: true });
        if (job.target === 'grupo') {
          await setDoc(metaRef, { groupPhotos: arrayUnion(entry) }, { merge: true });
        } else {
          const person = people.find(p => p.id === job.target);
          const ref = doc(db, mediaItemPath(appId, job.target, eventId));
          const base = { studentId: job.target, studentName: person?.name || '', eventId, eventTitle, eventDate, updatedAt: serverTimestamp() };
          if (job.kind === 'video') {
            const prev = itemsRef.current[job.target]?.video;
            await setDoc(ref, { ...base, video: entry }, { merge: true });
            if (prev?.path && prev.path !== path) { try { await deleteObject(stRef(storage, prev.path)); } catch {} }
          } else {
            await setDoc(ref, { ...base, photos: arrayUnion(entry) }, { merge: true });
          }
        }
        setJob({ status: 'done', progress: 1 });
      } catch (e) {
        console.error('Subida falló:', e);
        setJob({ status: 'error', error: e?.code || e?.message || 'Error' });
      } finally {
        runningRef.current = false;
        setQueue(q => [...q]);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, db, appId, eventId]);

  const setTarget = (key, target) => setQueue(q => q.map(j => (j.key === key ? { ...j, target, status: j.status === 'error' ? 'pending' : j.status } : j)));
  const retry = (key) => setQueue(q => q.map(j => (j.key === key ? { ...j, status: 'pending', error: '', progress: 0 } : j)));
  const dropJob = (key) => setQueue(q => q.filter(j => j.key !== key || j.status === 'uploading'));
  const clearDone = () => setQueue(q => q.filter(j => j.status !== 'done' && j.status !== 'invalid'));

  const removeVideo = async (pid) => {
    const v = items[pid]?.video;
    if (!v || !(await appConfirm('¿Borrar este video? El alumno deja de verlo.'))) return;
    try {
      await updateDoc(doc(db, mediaItemPath(appId, pid, eventId)), { video: deleteField(), updatedAt: serverTimestamp() });
      if (v.path) { try { await deleteObject(stRef(storage, v.path)); } catch {} }
      say('Video borrado');
    } catch (e) { console.error(e); say(`No se pudo borrar: ${e.message}`, 'error'); }
  };
  const removePhoto = async (pid, ph) => {
    if (!(await appConfirm('¿Borrar esta foto?'))) return;
    try {
      if (pid === 'grupo') await updateDoc(doc(db, mediaMetaPath(appId, eventId)), { groupPhotos: arrayRemove(ph) });
      else await updateDoc(doc(db, mediaItemPath(appId, pid, eventId)), { photos: arrayRemove(ph), updatedAt: serverTimestamp() });
      if (ph.path) { try { await deleteObject(stRef(storage, ph.path)); } catch {} }
      say('Foto borrada');
    } catch (e) { console.error(e); say(`No se pudo borrar: ${e.message}`, 'error'); }
  };

  const hasMaterial = (pid) => !!(items[pid]?.video || (items[pid]?.photos || []).length);
  const withMaterial = people.filter(p => hasMaterial(p.id));
  const withVideo = people.filter(p => items[p.id]?.video);
  const viewed = people.filter(p => items[p.id]?.viewedAt);
  const published = meta?.published === true;
  const groupPhotos = Array.isArray(meta?.groupPhotos) ? meta.groupPhotos : [];
  const uploading = queue.some(j => j.status === 'uploading' || (j.status === 'pending' && j.target));
  const unassigned = queue.filter(j => j.status === 'pending' && !j.target);

  const notify = async (ids, body) => {
    if (!ids.length) return 0;
    try {
      const fn = httpsCallable(getFunctions(), 'sendPushNotification');
      const r = await fn({ studentIds: ids, title: 'Estudio Sandra Paloschi 🎤', body, appId, url: `/#/checkin?a=${appId}` });
      return r.data?.sent || 0;
    } catch (e) { console.error('Push falló:', e); return 0; }
  };

  const publish = async () => {
    if (!withMaterial.length) { say('Todavía no hay material cargado.', 'info'); return; }
    if (uploading) { say('Esperá a que terminen de subirse los archivos.', 'info'); return; }
    if (!(await appConfirm(`¿Publicar? ${withMaterial.length} alumno(s) van a ver su material y les llega una notificación.`))) return;
    setPublishing(true);
    try {
      await setDoc(doc(db, mediaMetaPath(appId, eventId)), { eventId, eventTitle, eventDate, published: true, publishedAt: serverTimestamp() }, { merge: true });
      const sent = await notify(withMaterial.map(p => p.id), 'Ya podés ver tu video y tus fotos de la muestra');
      say(`Publicado. Notificación enviada a ${sent} celular(es).`);
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    finally { setPublishing(false); }
  };
  const remindNotViewed = async () => {
    const ids = withMaterial.filter(p => !items[p.id]?.viewedAt).map(p => p.id);
    if (!ids.length) { say('Todos ya lo vieron 🎉', 'info'); return; }
    setPublishing(true);
    const sent = await notify(ids, 'Tu video de la muestra te está esperando en el portal');
    setPublishing(false);
    say(`Aviso enviado a ${sent} celular(es) (${ids.length} alumnos sin verlo).`);
  };
  const unpublish = async () => {
    if (!(await appConfirm('¿Ocultar el material? Los alumnos dejan de verlo hasta que lo vuelvas a publicar.'))) return;
    try { await setDoc(doc(db, mediaMetaPath(appId, eventId)), { published: false }, { merge: true }); say('Material oculto'); }
    catch (e) { say(`Error: ${e.message}`, 'error'); }
  };
  const setUntil = async (val) => {
    try { await setDoc(doc(db, mediaMetaPath(appId, eventId)), { eventId, availableUntil: val || deleteField() }, { merge: true }); }
    catch (e) { say(`Error: ${e.message}`, 'error'); }
  };

  if (!isOpen) return null;
  const pct = people.length ? Math.round((withVideo.length / people.length) * 100) : 0;

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" footer={<></>}>
      <ModalHeader icon="🎬" title="Videos y fotos" subtitle={`${eventTitle} • ${fmtDate(eventDate)}`} />
      <div className="py-3 space-y-4">

        {/* Estado + publicar */}
        <div className="rounded-2xl border border-gray-100 bg-gray-50 p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-[180px]">
              <p className="text-sm font-semibold text-gray-900">
                {withVideo.length} de {people.length} con video · {viewed.length} ya lo vieron
              </p>
              <div className="h-1.5 bg-white rounded-full mt-1.5 overflow-hidden"><div className="h-full bg-[#993556] rounded-full transition-all" style={{ width: `${pct}%` }} /></div>
              <p className={`text-[11px] mt-1.5 font-semibold ${published ? 'text-emerald-700' : 'text-amber-700'}`}>
                {published ? '● Publicado: los alumnos ya lo ven' : '● Sin publicar: los alumnos todavía no ven nada'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {!published ? (
                <button onClick={publish} disabled={publishing} className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#993556] hover:bg-[#72243E] disabled:opacity-50">
                  {publishing ? 'Publicando…' : 'Publicar y avisar'}
                </button>
              ) : (<>
                <button onClick={remindNotViewed} disabled={publishing} className="px-3 py-2 rounded-xl text-xs font-bold text-[#72243E] bg-white border border-[#993556]/30 hover:bg-rose-50 disabled:opacity-50">Avisar a los que no lo vieron</button>
                <button onClick={unpublish} className="px-3 py-2 rounded-xl text-xs font-bold text-gray-600 bg-white border border-gray-200 hover:bg-gray-100">Ocultar</button>
              </>)}
            </div>
          </div>
          <label className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-gray-600">
            Disponible hasta
            <input type="date" value={meta?.availableUntil || ''} onChange={(e) => setUntil(e.target.value)} className="px-2 py-1 rounded-lg border border-gray-200 bg-white text-xs" />
            <span className="text-gray-400">{meta?.availableUntil ? '' : '(sin fecha: queda siempre)'}</span>
          </label>
        </div>

        {/* Zona de carga */}
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer?.files); }}
          onClick={() => fileRef.current?.click()}
          className={`cursor-pointer rounded-2xl border-2 border-dashed p-5 text-center transition ${dragOver ? 'border-[#993556] bg-rose-50' : 'border-gray-300 hover:border-[#993556]/60 bg-white'}`}>
          <div className="text-2xl">⬆️</div>
          <p className="text-sm font-semibold text-gray-800 mt-1">Arrastrá acá todos los videos y fotos juntos</p>
          <p className="text-[11px] text-gray-500 mt-0.5">o tocá para elegirlos. Si el archivo se llama como el alumno (ej. "Perez Juan.mp4") se asigna solo.</p>
          <input ref={fileRef} type="file" multiple accept="video/*,image/*" className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        </div>

        {/* Cola de subida */}
        {queue.length > 0 && (
          <div className="rounded-2xl border border-gray-100 bg-white overflow-hidden">
            <div className="flex items-center justify-between px-3 py-2 border-b border-gray-100">
              <p className="text-[11px] font-bold uppercase tracking-widest text-gray-400">
                Archivos ({queue.filter(j => j.status === 'done').length}/{queue.filter(j => j.status !== 'invalid').length} subidos)
                {unassigned.length > 0 && <span className="ml-2 normal-case tracking-normal text-amber-700">· {unassigned.length} para asignar</span>}
              </p>
              <button onClick={clearDone} className="text-[11px] font-semibold text-gray-500 hover:text-gray-800">Limpiar subidos</button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-gray-50">
              {queue.map(j => (
                <div key={j.key} className="px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
                  <span className="w-5 text-center">{j.kind === 'video' ? '🎬' : j.kind === 'photo' ? '🖼️' : '⚠️'}</span>
                  <span className="flex-1 min-w-[140px] truncate text-gray-800" title={j.file.name}>{j.file.name} <span className="text-gray-400">· {fmtSize(j.file.size)}</span></span>
                  {j.status === 'invalid' ? (
                    <span className="text-red-600 font-semibold">No es video ni foto</span>
                  ) : j.status === 'pending' || j.status === 'error' ? (
                    <select value={j.target} onChange={(e) => setTarget(j.key, e.target.value)}
                      className={`max-w-[190px] px-2 py-1 rounded-lg border text-xs ${j.target ? 'border-gray-200' : 'border-amber-400 bg-amber-50 text-amber-800'}`}>
                      <option value="">¿De quién es?</option>
                      {j.kind === 'photo' && <option value="grupo">📸 Foto grupal (todos)</option>}
                      {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  ) : (
                    <span className="text-gray-500 truncate max-w-[190px]">{j.target === 'grupo' ? 'Foto grupal' : (people.find(p => p.id === j.target)?.name || '')}</span>
                  )}
                  <span className="w-24 text-right">
                    {j.status === 'uploading' && (
                      <span className="inline-flex items-center gap-1.5 w-full">
                        <span className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden"><span className="block h-full bg-[#993556]" style={{ width: `${Math.round(j.progress * 100)}%` }} /></span>
                        <span className="tabular-nums text-gray-600">{Math.round(j.progress * 100)}%</span>
                      </span>
                    )}
                    {j.status === 'done' && <span className="text-emerald-600 font-semibold">✓ Listo</span>}
                    {j.status === 'pending' && (j.target ? <span className="text-gray-400">En espera</span> : <span className="text-amber-700 font-semibold">Asignar</span>)}
                    {j.status === 'error' && <button onClick={() => retry(j.key)} className="text-red-600 font-semibold underline" title={j.error}>Reintentar</button>}
                  </span>
                  {(j.status === 'pending' || j.status === 'error' || j.status === 'invalid') && (
                    <button onClick={() => dropJob(j.key)} className="text-gray-300 hover:text-red-600" aria-label="Quitar">✕</button>
                  )}
                </div>
              ))}
            </div>
            {uploading && <p className="px-3 py-2 text-[11px] text-amber-700 bg-amber-50 border-t border-amber-100">Subiendo… no cierres esta ventana hasta que termine.</p>}
          </div>
        )}

        {/* Fotos grupales */}
        <div className="rounded-2xl border border-gray-100 bg-white p-3">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-widest text-gray-400">Fotos grupales ({groupPhotos.length}) · las ven todos</p>
            <button onClick={() => groupRef.current?.click()} className="px-3 py-1.5 rounded-lg text-[11px] font-bold text-gray-700 bg-gray-100 hover:bg-gray-200">+ Subir foto grupal</button>
            <input ref={groupRef} type="file" multiple accept="image/*" className="hidden" onChange={(e) => { addFiles(e.target.files, true); e.target.value = ''; }} />
          </div>
          {groupPhotos.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {groupPhotos.map(ph => (
                <div key={ph.path || ph.url} className="relative">
                  <a href={ph.url} target="_blank" rel="noreferrer"><img src={ph.url} alt="" className="h-16 w-16 object-cover rounded-lg border border-gray-100" loading="lazy" /></a>
                  <button onClick={() => removePhoto('grupo', ph)} className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-white border border-gray-200 text-[10px] text-gray-500 hover:text-red-600" aria-label="Borrar">✕</button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Lista de alumnos */}
        <div className="rounded-2xl border border-gray-100 bg-white overflow-hidden">
          <div className="hidden sm:flex px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-gray-400 border-b border-gray-100">
            <span className="flex-1">Alumno</span><span className="w-20 text-center">Video</span><span className="w-16 text-center">Fotos</span><span className="w-20 text-center">Visto</span>
          </div>
          {people.length === 0 && <p className="p-4 text-xs text-gray-400 text-center">Esta muestra no tiene alumnos cargados.</p>}
          {people.map(p => {
            const it = items[p.id] || {};
            const photos = Array.isArray(it.photos) ? it.photos : [];
            const open = expanded === p.id;
            return (
              <div key={p.id} className="border-b border-gray-50 last:border-b-0">
                <button onClick={() => setExpanded(open ? null : p.id)} className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-gray-50">
                  <span className="w-8 h-8 rounded-full bg-rose-100 text-[#72243E] text-[11px] font-bold grid place-items-center flex-shrink-0">{initials(p.name)}</span>
                  <span className="flex-1 min-w-0 truncate text-sm text-gray-900">{p.name}</span>
                  <span className={`w-20 text-center text-xs font-semibold ${it.video ? 'text-emerald-600' : 'text-amber-600'}`}>{it.video ? `✓ ${fmtSize(it.video.size)}` : 'Falta'}</span>
                  <span className={`w-16 text-center text-xs ${photos.length ? 'text-emerald-600 font-semibold' : 'text-gray-300'}`}>{photos.length || '—'}</span>
                  <span className={`w-20 text-center text-[11px] ${it.viewedAt ? 'text-emerald-600' : 'text-gray-300'}`}>
                    {it.viewedAt ? `👁 ${it.views || 1}×${it.downloadedAt ? ' · ⬇' : ''}` : '—'}
                  </span>
                </button>
                {open && (
                  <div className="px-3 pb-3 sm:pl-12 space-y-2">
                    {it.video ? (
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <video src={it.video.url} controls playsInline preload="metadata" className="w-full max-w-sm rounded-lg bg-black" />
                        <span className="text-gray-500 truncate max-w-[220px]">{it.video.name}</span>
                        <button onClick={() => removeVideo(p.id)} className="text-red-600 font-semibold">Borrar video</button>
                      </div>
                    ) : <p className="text-xs text-gray-400">Sin video. Arrastralo arriba (se reemplaza si ya tenía uno).</p>}
                    {photos.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {photos.map(ph => (
                          <div key={ph.path || ph.url} className="relative">
                            <a href={ph.url} target="_blank" rel="noreferrer"><img src={ph.url} alt="" className="h-16 w-16 object-cover rounded-lg border border-gray-100" loading="lazy" /></a>
                            <button onClick={() => removePhoto(p.id, ph)} className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-white border border-gray-200 text-[10px] text-gray-500 hover:text-red-600" aria-label="Borrar">✕</button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="text-[11px] text-gray-400">Recomendado: video MP4 (H.264) 1080p, fotos JPG. Subir un video nuevo para un alumno reemplaza el anterior.</p>
      </div>
    </Modal>
  );
};

// =====================================================================
// ADMIN: resumen en la ficha del alumno
// =====================================================================
export const StudentMediaSummary = ({ db, appId, studentId }) => {
  const [rows, setRows] = React.useState([]);
  React.useEffect(() => {
    if (!db || !appId || !studentId) return;
    return onSnapshot(fsCollection(db, `artifacts/${appId}/studentMedia/${studentId}/items`),
      (s) => setRows(s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.eventDate).localeCompare(String(a.eventDate)))),
      () => setRows([]));
  }, [db, appId, studentId]);
  if (!rows.length) return null;
  return (
    <div className="mt-3 rounded-xl border border-gray-100 bg-white p-3">
      <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-1.5">Muestras · videos y fotos</p>
      {rows.map(r => (
        <div key={r.id} className="flex flex-wrap items-center gap-2 text-xs py-1">
          <span className="font-semibold text-gray-800">{r.eventTitle || 'Muestra'}</span>
          <span className="text-gray-400">{fmtDate(r.eventDate)}</span>
          <span className="text-gray-600">· {r.video ? 'video' : 'sin video'}{(r.photos || []).length ? ` + ${(r.photos || []).length} foto(s)` : ''}</span>
          <span className={r.viewedAt ? 'text-emerald-600 font-semibold' : 'text-gray-400'}>
            {r.viewedAt ? `· visto ${r.viewedAt?.toDate ? r.viewedAt.toDate().toLocaleDateString('es-AR') : ''}` : '· todavía no lo vio'}
          </span>
          {r.video?.url && <a href={r.video.url} target="_blank" rel="noreferrer" className="text-[#993556] font-semibold underline">Ver</a>}
        </div>
      ))}
    </div>
  );
};

// =====================================================================
// PORTAL DEL ALUMNO
// =====================================================================
const fetchAsFile = async (entry, onProgress) => {
  const res = await fetch(entry.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = entry.type || res.headers.get('content-type') || guessType(entry.name);
  const total = Number(res.headers.get('content-length')) || Number(entry.size) || 0;
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (!reader) { const b = await res.blob(); return new File([b], entry.name || 'archivo', { type }); }
  const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    if (total && onProgress) onProgress(Math.min(1, got / total));
  }
  return new File(chunks, entry.name || 'archivo', { type });
};
const saveFile = (file) => {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};

// Botones Compartir / Descargar de un archivo. Compartir en dos toques:
// el celular exige que navigator.share salga directo de un toque, y bajar
// un video de 150 MB tarda más que eso. Primero lo prepara, después comparte.
const MediaActions = ({ entry, title, onDownloaded, compact = false }) => {
  const [state, setState] = React.useState({ phase: 'idle', p: 0, file: null, mode: null });
  const canShareFiles = typeof navigator !== 'undefined' && !!navigator.canShare;
  const prepare = async (mode) => {
    if (state.file) return state.file;
    setState(s => ({ ...s, phase: 'loading', p: 0, mode }));
    const f = await fetchAsFile(entry, (p) => setState(s => ({ ...s, p })));
    setState(s => ({ ...s, phase: 'ready', file: f }));
    return f;
  };
  const onShare = async () => {
    try {
      if (state.file) {
        if (navigator.canShare?.({ files: [state.file] })) await navigator.share({ files: [state.file], title });
        else saveFile(state.file);
        onDownloaded && onDownloaded();
        return;
      }
      await prepare('share');
    } catch (e) {
      if (e?.name === 'AbortError') return;
      console.warn('Compartir falló, abro el archivo:', e);
      setState({ phase: 'idle', p: 0, file: null, mode: null });
      try { if (navigator.share) { await navigator.share({ title, url: entry.url }); return; } } catch {}
      window.open(entry.url, '_blank', 'noopener');
    }
  };
  const onDownload = async () => {
    try {
      const f = await prepare('download');
      saveFile(f);
      onDownloaded && onDownloaded();
    } catch (e) {
      console.warn('Descarga falló, abro el archivo:', e);
      setState({ phase: 'idle', p: 0, file: null, mode: null });
      window.open(entry.url, '_blank', 'noopener');
    }
  };
  const loading = state.phase === 'loading';
  const ready = state.phase === 'ready';
  const pct = Math.round(state.p * 100);
  const btn = compact ? 'py-2 text-xs' : 'py-2.5 text-sm';
  return (
    <div className="flex gap-2">
      <button onClick={onShare} disabled={loading}
        className={`flex-1 ${btn} rounded-xl font-semibold text-white bg-[#993556] active:bg-[#72243E] disabled:opacity-70`}>
        {loading && state.mode === 'share' ? `Preparando… ${pct}%` : ready && canShareFiles ? '¡Listo! Tocá para compartir' : 'Compartir'}
      </button>
      <button onClick={onDownload} disabled={loading}
        className={`flex-1 ${btn} rounded-xl font-semibold text-gray-800 bg-white border border-gray-300 active:bg-gray-100 disabled:opacity-70`}>
        {loading && state.mode === 'download' ? `Bajando… ${pct}%` : 'Descargar'}
      </button>
    </div>
  );
};

const MuestraViewer = ({ row, onClose, onDownloaded }) => {
  const { item, meta } = row;
  const [photo, setPhoto] = React.useState(null);
  const own = Array.isArray(item.photos) ? item.photos : [];
  const group = Array.isArray(meta.groupPhotos) ? meta.groupPhotos : [];
  const title = item.eventTitle || meta.eventTitle || 'Muestra';
  return (
    <Modal isOpen onClose={onClose} size="md" footer={<></>}>
      {photo ? (
        <div className="space-y-3 pt-6 sm:pt-0">
          <button onClick={() => setPhoto(null)} className="text-sm font-semibold text-[#993556]">‹ Volver</button>
          <img src={photo.url} alt="" className="w-full max-h-[60dvh] object-contain rounded-xl bg-gray-50" />
          <MediaActions entry={photo} title={title} onDownloaded={onDownloaded} />
        </div>
      ) : (
        <div className="space-y-3 pt-6 sm:pt-0">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-widest text-[#993556]">Tu muestra</p>
            <p className="text-lg font-semibold text-gray-900 leading-tight">{title}</p>
            <p className="text-xs text-gray-500">{fmtDate(item.eventDate || meta.eventDate)}</p>
          </div>
          {item.video && (<>
            <video src={item.video.url} controls playsInline preload="metadata" poster={own[0]?.url}
              className="w-full max-h-[50dvh] rounded-2xl bg-black" />
            <MediaActions entry={item.video} title={title} onDownloaded={onDownloaded} />
            <p className="text-[11px] text-gray-400 -mt-1">"Descargar" guarda el video con la calidad original. WhatsApp lo comprime al mandarlo.</p>
          </>)}
          {(own.length > 0 || group.length > 0) && (
            <div>
              <p className="text-xs font-semibold text-gray-600 mb-1.5">Fotos · tocá una para verla en grande</p>
              <div className="grid grid-cols-3 gap-1.5">
                {own.map(ph => (
                  <button key={ph.path || ph.url} onClick={() => setPhoto(ph)} className="aspect-square rounded-xl overflow-hidden bg-gray-100">
                    <img src={ph.url} alt="" loading="lazy" className="w-full h-full object-cover" />
                  </button>
                ))}
                {group.map(ph => (
                  <button key={ph.path || ph.url} onClick={() => setPhoto(ph)} className="relative aspect-square rounded-xl overflow-hidden bg-gray-100">
                    <img src={ph.url} alt="" loading="lazy" className="w-full h-full object-cover" />
                    <span className="absolute bottom-1 left-1 text-[9px] font-semibold bg-white/90 text-gray-700 px-1.5 rounded">Grupal</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {meta.availableUntil && <p className="text-[11px] text-gray-400">Disponible hasta el {fmtDate(meta.availableUntil)}. Descargalo para guardarlo.</p>}
        </div>
      )}
    </Modal>
  );
};

// Tarjeta(s) en Inicio. No muestra nada si no hay material publicado.
// preview = vista previa del admin ("ver como alumno"): muestra también lo
// no publicado (marcado) y no cuenta como visto.
export const StudentMuestraCards = ({ db, appId, studentId, preview = false }) => {
  const [rows, setRows] = React.useState([]);
  const [open, setOpen] = React.useState(null);

  React.useEffect(() => {
    if (!db || !appId || !studentId) return;
    let alive = true;
    const unsub = onSnapshot(fsCollection(db, `artifacts/${appId}/studentMedia/${studentId}/items`), async (snap) => {
      const all = await Promise.all(snap.docs.map(async (d) => {
        const item = { id: d.id, ...d.data() };
        try { const m = await getDoc(doc(db, mediaMetaPath(appId, d.id))); return { item, meta: m.exists() ? m.data() : {} }; }
        catch { return { item, meta: {} }; }
      }));
      if (!alive) return;
      const today = getLocalToday();
      setRows(all
        .filter(r => r.item.video || (r.item.photos || []).length)
        .filter(r => (preview || r.meta.published === true) && (!r.meta.availableUntil || r.meta.availableUntil >= today))
        .sort((a, b) => String(b.item.eventDate).localeCompare(String(a.item.eventDate))));
    }, (e) => console.warn('studentMedia', e));
    return () => { alive = false; unsub(); };
  }, [db, appId, studentId, preview]);

  const markViewed = async (row) => {
    if (preview) return;
    try {
      await updateDoc(doc(db, mediaItemPath(appId, studentId, row.item.id)), {
        ...(row.item.viewedAt ? {} : { viewedAt: serverTimestamp() }),
        lastViewedAt: serverTimestamp(), views: increment(1),
      });
    } catch (e) { console.warn('No se pudo marcar visto', e); }
  };
  const markDownloaded = async (row) => {
    if (preview) return;
    try { await updateDoc(doc(db, mediaItemPath(appId, studentId, row.item.id)), { downloadedAt: serverTimestamp() }); } catch {}
  };

  if (!rows.length) return null;
  return (<>
    {rows.map(row => {
      const { item, meta } = row;
      const cover = (item.photos || [])[0]?.url || (meta.groupPhotos || [])[0]?.url;
      const isNew = !item.viewedAt;
      const nPhotos = (item.photos || []).length + (meta.groupPhotos || []).length;
      const year = String(item.eventDate || '').slice(0, 4);
      return (
        <button key={item.id} onClick={() => { setOpen(row); markViewed(row); }}
          className={`w-full text-left rounded-3xl overflow-hidden bg-white ${isNew ? 'border-2 border-[#993556]' : 'border border-gray-100'}`}>
          <div className="relative h-32 bg-[#72243E] grid place-items-center">
            {cover && <img src={cover} alt="" className="absolute inset-0 w-full h-full object-cover opacity-80" loading="lazy" />}
            <span className="relative w-12 h-12 rounded-full bg-white/90 grid place-items-center text-[#993556] text-xl pl-0.5">▶</span>
            {isNew && <span className="absolute top-2 left-2 text-[11px] font-bold bg-amber-300 text-amber-900 px-2 py-0.5 rounded-full">Nuevo</span>}
            {preview && meta.published !== true && <span className="absolute top-2 right-2 text-[11px] font-bold bg-white text-gray-700 px-2 py-0.5 rounded-full">Sin publicar</span>}
          </div>
          <div className="p-3.5">
            <p className="text-sm font-semibold text-gray-900">{isNew ? 'Ya está tu video de la muestra 🎤' : `Tu muestra ${year}`}</p>
            <p className="text-xs text-gray-500 mt-0.5">{item.eventTitle || meta.eventTitle || 'Muestra'} · {item.video ? 'video' : ''}{item.video && nPhotos ? ' + ' : ''}{nPhotos ? `${nPhotos} foto${nPhotos === 1 ? '' : 's'}` : ''}</p>
            <span className="mt-2.5 block w-full text-center py-2.5 rounded-xl text-sm font-semibold text-white bg-[#993556]">Ver mi muestra</span>
          </div>
        </button>
      );
    })}
    {open && <MuestraViewer row={open} onClose={() => setOpen(null)} onDownloaded={() => markDownloaded(open)} />}
  </>);
};
