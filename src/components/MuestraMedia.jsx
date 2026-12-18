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
import { storage } from '../firebaseStorage.js';
import { Modal, ModalHeader } from './Modal.jsx';
import { appConfirm } from '../utils/dialogs.js';
import { getLocalToday } from '../utils/dateHelpers.js';

export const mediaItemPath = (appId, studentId, eventId) => `artifacts/${appId}/studentMedia/${studentId}/items/${eventId}`;
export const mediaMetaPath = (appId, eventId) => `artifacts/${appId}/eventMedia/${eventId}`;

// ---------- utilidades ----------
export const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export const tokens = (s) => norm(s).replace(/\.[a-z0-9]{2,5}$/, '').split(/[^a-z0-9]+/).filter(t => t.length >= 2 && !/^\d+$/.test(t));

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
export const kindOf = (file) => {
  const t = file?.type || '';
  if (t.startsWith('video/') || VIDEO_EXT.test(file?.name || '')) return 'video';
  if (t.startsWith('image/') || PHOTO_EXT.test(file?.name || '')) return 'photo';
  return null;
};
export const guessType = (name = '') => {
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
export const fmtSize = (b) => {
  const n = Number(b) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
};
export const fmtDate = (ymd) => { const [y, m, d] = String(ymd || '').split('-'); return d ? `${d}/${m}/${y}` : (ymd || ''); };
const initials = (name = '') => { const p = name.trim().split(/\s+/); return ((p[0]?.[0] || '') + (p[1]?.[0] || '')).toUpperCase() || '?'; };

export const uploadFile = (path, file, onProgress) => new Promise((resolve, reject) => {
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
// ADMIN: selector de alumnos (uno o varios)
// =====================================================================
export const PeoplePicker = ({ people, value = [], onDone, onCancel, allowGroup = false, title = 'Elegí a quién va' }) => {
  const [sel, setSel] = React.useState(() => new Set(value));
  const [q, setQ] = React.useState('');
  const list = people.filter(p => !q || norm(p.name).includes(norm(q)));
  const toggle = (id) => setSel(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = list.length > 0 && list.every(p => sel.has(p.id));
  return (
    <div className="w-full mt-2 rounded-xl border border-[#993556]/30 bg-rose-50/40 p-2.5" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-2 mb-2">
        <p className="text-[11px] font-bold text-[#72243E] flex-1">{title}</p>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar…" className="w-32 px-2 py-1 rounded-lg border border-gray-200 text-xs bg-white" />
      </div>
      <div className="flex flex-wrap gap-1.5 mb-2">
        <button type="button" onClick={() => setSel(prev => { const n = new Set(prev); list.forEach(p => allOn ? n.delete(p.id) : n.add(p.id)); n.delete('grupo'); return n; })}
          className="px-2 py-1 rounded-lg text-[11px] font-semibold bg-white border border-gray-200 text-gray-700">{allOn ? 'Quitar todos' : 'Elegir todos'}</button>
        {allowGroup && (
          <button type="button" onClick={() => onDone(['grupo'])} className="px-2 py-1 rounded-lg text-[11px] font-semibold bg-white border border-gray-200 text-gray-700">📸 Foto grupal (la ven todos)</button>
        )}
      </div>
      <div className="max-h-44 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-x-3">
        {list.map(p => (
          <label key={p.id} className="flex items-center gap-2 py-1 text-xs text-gray-800 cursor-pointer">
            <input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} className="accent-[#993556]" />
            <span className="truncate">{p.name}</span>
          </label>
        ))}
        {list.length === 0 && <p className="text-xs text-gray-400 py-2">Nadie coincide con la búsqueda.</p>}
      </div>
      <div className="flex justify-end gap-2 mt-2">
        <button type="button" onClick={onCancel} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-600">Cancelar</button>
        <button type="button" onClick={() => onDone([...sel].filter(x => x !== 'grupo'))} disabled={sel.size === 0}
          className="px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-[#993556] disabled:opacity-40">Listo ({[...sel].filter(x => x !== 'grupo').length})</button>
      </div>
    </div>
  );
};

// =====================================================================
// ADMIN: pestaña "Videos y fotos" de la muestra
// =====================================================================
// Cada archivo se sube UNA vez a Storage y se anota en el doc de cada alumno
// elegido. Video para un solo alumno -> "video" (su video; uno nuevo lo
// reemplaza). Video para varios -> se suma a "videos" de cada uno (grupales).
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
  const nameOf = (id) => people.find(p => p.id === id)?.name || '';

  const [meta, setMeta] = React.useState({});
  const [items, setItems] = React.useState({});
  const [queue, setQueue] = React.useState([]);
  const [expanded, setExpanded] = React.useState(null);
  const [picking, setPicking] = React.useState(null); // key de la cola o "share:<path>"
  const [dragOver, setDragOver] = React.useState(false);
  const [publishing, setPublishing] = React.useState(false);
  const fileRef = React.useRef(null);
  const groupRef = React.useRef(null);
  const runningRef = React.useRef(false);
  const itemsRef = React.useRef({});
  itemsRef.current = items;
  const metaRef = React.useRef({});
  metaRef.current = meta;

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

  // Cuántos alumnos (o la grupal) usan un archivo: para no borrarlo de Storage
  // mientras alguien más lo tenga.
  const refCount = (path) => {
    let n = 0;
    for (const it of Object.values(itemsRef.current)) {
      if (!it) continue;
      if (it.video?.path === path) n++;
      n += (it.videos || []).filter(v => v.path === path).length;
      n += (it.photos || []).filter(v => v.path === path).length;
    }
    n += (metaRef.current?.groupPhotos || []).filter(v => v.path === path).length;
    return n;
  };
  const whoHas = (path) => people.filter(p => {
    const it = items[p.id]; if (!it) return false;
    return it.video?.path === path || (it.videos || []).some(v => v.path === path) || (it.photos || []).some(v => v.path === path);
  });

  const addFiles = (fileList, forceGroup = false) => {
    const arr = Array.from(fileList || []);
    if (!arr.length) return;
    const now = Date.now();
    const next = arr.map((file, i) => {
      const kind = kindOf(file);
      let targets = [];
      if (kind && forceGroup && kind === 'photo') targets = ['grupo'];
      else if (kind) {
        const m = matchParticipant(file.name, people);
        if (m) targets = [m.id];
        else if (kind === 'photo' && /grup|todos|elenco/i.test(file.name)) targets = ['grupo'];
      }
      return { key: `${now}_${i}_${file.name}`, file, kind, targets, status: kind ? 'pending' : 'invalid', progress: 0, error: '' };
    });
    setQueue(q => [...q, ...next]);
  };

  // Anota un archivo ya subido en el/los alumnos elegidos.
  const attach = async (entry, kind, targets, forceShared = false) => {
    const mRef = doc(db, mediaMetaPath(appId, eventId));
    await setDoc(mRef, { eventId, eventTitle, eventDate, updatedAt: serverTimestamp() }, { merge: true });
    if (targets.includes('grupo')) { await setDoc(mRef, { groupPhotos: arrayUnion(entry) }, { merge: true }); return; }
    const shared = forceShared || targets.length > 1;
    for (const sid of targets) {
      const ref = doc(db, mediaItemPath(appId, sid, eventId));
      const base = { studentId: sid, studentName: nameOf(sid), eventId, eventTitle, eventDate, updatedAt: serverTimestamp() };
      if (kind === 'video' && !shared) {
        const prev = itemsRef.current[sid]?.video;
        await setDoc(ref, { ...base, video: entry }, { merge: true });
        if (prev?.path && prev.path !== entry.path && refCount(prev.path) <= 1) { try { await deleteObject(stRef(storage, prev.path)); } catch {} }
      } else if (kind === 'video') {
        await setDoc(ref, { ...base, videos: arrayUnion(entry) }, { merge: true });
      } else {
        await setDoc(ref, { ...base, photos: arrayUnion(entry) }, { merge: true });
      }
    }
  };

  // Sube de a un archivo por vez (los videos pesan; en paralelo se traba la conexión).
  React.useEffect(() => {
    if (runningRef.current) return;
    const job = queue.find(j => j.status === 'pending' && j.targets.length && picking !== j.key);
    if (!job || !db || !appId || !eventId) return;
    runningRef.current = true;
    const setJob = (patch) => setQueue(q => q.map(j => (j.key === job.key ? { ...j, ...patch } : j)));
    (async () => {
      setJob({ status: 'uploading', progress: 0 });
      try {
        const safe = job.file.name.replace(/[^\w.\-]+/g, '_');
        const folder = job.targets.length === 1 ? job.targets[0] : 'compartidos';
        const path = `artifacts/${appId}/muestras/${eventId}/${folder}/${Date.now()}_${safe}`;
        const url = await uploadFile(path, job.file, (p) => setJob({ progress: p }));
        const entry = { url, path, name: job.file.name, size: job.file.size, type: job.file.type || guessType(job.file.name), uploadedAt: Date.now(), ...(job.targets.length > 1 ? { shared: true } : {}) };
        await attach(entry, job.kind, job.targets);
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
  }, [queue, picking, db, appId, eventId]);

  const setTargets = (key, targets) => setQueue(q => q.map(j => (j.key === key ? { ...j, targets, status: j.status === 'error' ? 'pending' : j.status } : j)));
  const retry = (key) => setQueue(q => q.map(j => (j.key === key ? { ...j, status: 'pending', error: '', progress: 0 } : j)));
  const dropJob = (key) => setQueue(q => q.filter(j => j.key !== key || j.status === 'uploading'));
  const clearDone = () => setQueue(q => q.filter(j => j.status !== 'done' && j.status !== 'invalid'));
  const targetLabel = (t) => !t.length ? '' : t[0] === 'grupo' ? '📸 Foto grupal' : t.length === 1 ? nameOf(t[0]) : `${t.length} alumnos`;

  // Sumar alumnos a algo ya subido (sin volver a subirlo).
  const shareWith = async (entry, kind, ids) => {
    const add = ids.filter(id => !whoHas(entry.path).some(p => p.id === id));
    if (!add.length) { setPicking(null); return; }
    try {
      const e2 = { ...entry, shared: true };
      // para los que se suman, un video siempre entra como video grupal
      // (nunca pisa "su video" propio)
      await attach(e2, kind, add, true);
      say(`Agregado a ${add.length} alumno(s)`);
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    setPicking(null);
  };

  const removeEntry = async (pid, field, entry) => {
    const others = whoHas(entry.path).filter(p => p.id !== pid).length;
    const msg = others ? `¿Quitárselo a ${nameOf(pid)}? Los otros ${others} lo siguen teniendo.` : '¿Borrar este archivo? El alumno deja de verlo.';
    if (!(await appConfirm(msg))) return;
    try {
      const ref = doc(db, mediaItemPath(appId, pid, eventId));
      if (field === 'video') await updateDoc(ref, { video: deleteField(), updatedAt: serverTimestamp() });
      else await updateDoc(ref, { [field]: arrayRemove(entry), updatedAt: serverTimestamp() });
      if (!others && entry.path && refCount(entry.path) <= 1) { try { await deleteObject(stRef(storage, entry.path)); } catch {} }
      say(others ? 'Quitado' : 'Borrado');
    } catch (e) { console.error(e); say(`No se pudo: ${e.message}`, 'error'); }
  };
  const removeGroupPhoto = async (ph) => {
    if (!(await appConfirm('¿Borrar esta foto grupal?'))) return;
    try {
      await updateDoc(doc(db, mediaMetaPath(appId, eventId)), { groupPhotos: arrayRemove(ph) });
      if (ph.path && refCount(ph.path) <= 1) { try { await deleteObject(stRef(storage, ph.path)); } catch {} }
      say('Foto borrada');
    } catch (e) { console.error(e); say(`No se pudo borrar: ${e.message}`, 'error'); }
  };

  const vidsOf = (it) => [...(it?.video ? [it.video] : []), ...((it?.videos) || [])];
  const hasMaterial = (pid) => !!(vidsOf(items[pid]).length || (items[pid]?.photos || []).length);
  const withMaterial = people.filter(p => hasMaterial(p.id));
  const withVideo = people.filter(p => vidsOf(items[p.id]).length);
  const viewed = people.filter(p => items[p.id]?.viewedAt);
  const published = meta?.published === true;
  const groupPhotos = Array.isArray(meta?.groupPhotos) ? meta.groupPhotos : [];
  const uploading = queue.some(j => j.status === 'uploading' || (j.status === 'pending' && j.targets.length));
  const unassigned = queue.filter(j => j.status === 'pending' && !j.targets.length);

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

  const EntryTile = ({ pid, field, entry, isVideo }) => {
    const others = whoHas(entry.path).filter(p => p.id !== pid);
    const pk = `share:${pid}:${entry.path}`;
    return (
      <div className="flex flex-col gap-1 w-full">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {isVideo
            ? <video src={entry.url} controls playsInline preload="metadata" className="w-full max-w-sm rounded-lg bg-black" />
            : <a href={entry.url} target="_blank" rel="noreferrer"><img src={entry.url} alt="" className="h-16 w-16 object-cover rounded-lg border border-gray-100" loading="lazy" /></a>}
          <div className="flex flex-col gap-0.5 min-w-0">
            <span className="text-gray-500 truncate max-w-[220px]">{isVideo ? (field === 'video' ? '🎬 Su video' : '🎬 Video grupal') : '🖼️'} {entry.name}</span>
            {others.length > 0 && <span className="text-[11px] text-[#72243E]">También: {others.map(o => o.name).join(', ')}</span>}
            <span className="flex gap-3">
              <button onClick={() => setPicking(picking === pk ? null : pk)} className="text-[#993556] font-semibold">+ Agregar alumnos</button>
              <button onClick={() => removeEntry(pid, field, entry)} className="text-red-600 font-semibold">{others.length ? 'Quitar' : 'Borrar'}</button>
            </span>
          </div>
        </div>
        {picking === pk && (
          <PeoplePicker people={people.filter(p => p.id !== pid && !others.some(o => o.id === p.id))} title="¿Quiénes más aparecen?"
            onCancel={() => setPicking(null)} onDone={(ids) => shareWith(entry, isVideo ? 'video' : 'photo', ids)} />
        )}
      </div>
    );
  };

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
          <p className="text-[11px] text-gray-500 mt-0.5">o tocá para elegirlos. Si el archivo se llama como el alumno (ej. "Perez Juan.mp4") se asigna solo. Las fotos y videos de varios se asignan a todos los que aparecen.</p>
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
            <div className="max-h-96 overflow-y-auto divide-y divide-gray-50">
              {queue.map(j => (
                <div key={j.key} className="px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
                  <span className="w-5 text-center">{j.kind === 'video' ? '🎬' : j.kind === 'photo' ? '🖼️' : '⚠️'}</span>
                  <span className="flex-1 min-w-[140px] truncate text-gray-800" title={j.file.name}>{j.file.name} <span className="text-gray-400">· {fmtSize(j.file.size)}</span></span>
                  {j.status === 'invalid' ? (
                    <span className="text-red-600 font-semibold">No es video ni foto</span>
                  ) : j.status === 'pending' || j.status === 'error' ? (
                    <button onClick={() => setPicking(picking === j.key ? null : j.key)}
                      className={`max-w-[200px] truncate px-2 py-1 rounded-lg border text-xs ${j.targets.length ? 'border-gray-200 text-gray-700' : 'border-amber-400 bg-amber-50 text-amber-800 font-semibold'}`}>
                      {j.targets.length ? `${targetLabel(j.targets)} ✎` : '¿De quién es? ▾'}
                    </button>
                  ) : (
                    <span className="text-gray-500 truncate max-w-[200px]" title={j.targets.map(nameOf).join(', ')}>{targetLabel(j.targets)}</span>
                  )}
                  <span className="w-24 text-right">
                    {j.status === 'uploading' && (
                      <span className="inline-flex items-center gap-1.5 w-full">
                        <span className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden"><span className="block h-full bg-[#993556]" style={{ width: `${Math.round(j.progress * 100)}%` }} /></span>
                        <span className="tabular-nums text-gray-600">{Math.round(j.progress * 100)}%</span>
                      </span>
                    )}
                    {j.status === 'done' && <span className="text-emerald-600 font-semibold">✓ Listo</span>}
                    {j.status === 'pending' && (j.targets.length ? <span className="text-gray-400">En espera</span> : <span className="text-amber-700 font-semibold">Asignar</span>)}
                    {j.status === 'error' && <button onClick={() => retry(j.key)} className="text-red-600 font-semibold underline" title={j.error}>Reintentar</button>}
                  </span>
                  {(j.status === 'pending' || j.status === 'error' || j.status === 'invalid') && (
                    <button onClick={() => dropJob(j.key)} className="text-gray-300 hover:text-red-600" aria-label="Quitar">✕</button>
                  )}
                  {picking === j.key && (
                    <PeoplePicker people={people} value={j.targets.filter(t => t !== 'grupo')} allowGroup={j.kind === 'photo'}
                      title={j.kind === 'video' ? '¿Quiénes están en este video?' : '¿Quiénes están en esta foto?'}
                      onCancel={() => setPicking(null)} onDone={(ids) => { setTargets(j.key, ids); setPicking(null); }} />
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
            <p className="text-[11px] font-bold uppercase tracking-widest text-gray-400">Fotos de todo el elenco ({groupPhotos.length}) · las ven todos</p>
            <button onClick={() => groupRef.current?.click()} className="px-3 py-1.5 rounded-lg text-[11px] font-bold text-gray-700 bg-gray-100 hover:bg-gray-200">+ Subir</button>
            <input ref={groupRef} type="file" multiple accept="image/*" className="hidden" onChange={(e) => { addFiles(e.target.files, true); e.target.value = ''; }} />
          </div>
          {groupPhotos.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {groupPhotos.map(ph => (
                <div key={ph.path || ph.url} className="relative">
                  <a href={ph.url} target="_blank" rel="noreferrer"><img src={ph.url} alt="" className="h-16 w-16 object-cover rounded-lg border border-gray-100" loading="lazy" /></a>
                  <button onClick={() => removeGroupPhoto(ph)} className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-white border border-gray-200 text-[10px] text-gray-500 hover:text-red-600" aria-label="Borrar">✕</button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Lista de alumnos */}
        <div className="rounded-2xl border border-gray-100 bg-white overflow-hidden">
          <div className="hidden sm:flex px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-gray-400 border-b border-gray-100">
            <span className="flex-1">Alumno</span><span className="w-20 text-center">Videos</span><span className="w-16 text-center">Fotos</span><span className="w-20 text-center">Visto</span>
          </div>
          {people.length === 0 && <p className="p-4 text-xs text-gray-400 text-center">Esta muestra no tiene alumnos cargados.</p>}
          {people.map(p => {
            const it = items[p.id] || {};
            const photos = Array.isArray(it.photos) ? it.photos : [];
            const extra = Array.isArray(it.videos) ? it.videos : [];
            const nV = (it.video ? 1 : 0) + extra.length;
            const open = expanded === p.id;
            return (
              <div key={p.id} className="border-b border-gray-50 last:border-b-0">
                <button onClick={() => setExpanded(open ? null : p.id)} className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-gray-50">
                  <span className="w-8 h-8 rounded-full bg-rose-100 text-[#72243E] text-[11px] font-bold grid place-items-center flex-shrink-0">{initials(p.name)}</span>
                  <span className="flex-1 min-w-0 truncate text-sm text-gray-900">{p.name}</span>
                  <span className={`w-20 text-center text-xs font-semibold ${nV ? 'text-emerald-600' : 'text-amber-600'}`}>{nV ? `✓ ${nV}` : 'Falta'}</span>
                  <span className={`w-16 text-center text-xs ${photos.length ? 'text-emerald-600 font-semibold' : 'text-gray-300'}`}>{photos.length || '—'}</span>
                  <span className={`w-20 text-center text-[11px] ${it.viewedAt ? 'text-emerald-600' : 'text-gray-300'}`}>
                    {it.viewedAt ? `👁 ${it.views || 1}×${it.downloadedAt ? ' · ⬇' : ''}` : '—'}
                  </span>
                </button>
                {open && (
                  <div className="px-3 pb-3 sm:pl-12 space-y-3">
                    {it.video && <EntryTile pid={p.id} field="video" entry={it.video} isVideo />}
                    {extra.map(v => <EntryTile key={v.path} pid={p.id} field="videos" entry={v} isVideo />)}
                    {!nV && <p className="text-xs text-gray-400">Sin video. Arrastralo arriba.</p>}
                    {photos.map(ph => <EntryTile key={ph.path} pid={p.id} field="photos" entry={ph} />)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="text-[11px] text-gray-400">Recomendado: video MP4 (H.264) 1080p, fotos JPG. Un video asignado a un solo alumno es "su video" (uno nuevo lo reemplaza); asignado a varios queda como video grupal para cada uno.</p>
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
          <span className="text-gray-600">· {(r.video ? 1 : 0) + (r.videos || []).length ? `${(r.video ? 1 : 0) + (r.videos || []).length} video(s)` : 'sin video'}{(r.photos || []).length ? ` + ${(r.photos || []).length} foto(s)` : ''}</span>
          <span className={r.viewedAt ? 'text-emerald-600 font-semibold' : 'text-gray-400'}>
            {r.viewedAt ? `· visto ${r.viewedAt?.toDate ? r.viewedAt.toDate().toLocaleDateString('es-AR') : ''}` : '· todavía no lo vio'}
          </span>
          {(r.video || (r.videos || [])[0])?.url && <a href={(r.video || r.videos[0]).url} target="_blank" rel="noreferrer" className="text-[#993556] font-semibold underline">Ver</a>}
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
export const MediaActions = ({ entry, title, onDownloaded, compact = false }) => {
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
  const vids = [...(item.video ? [item.video] : []), ...(Array.isArray(item.videos) ? item.videos : [])];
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
          {vids.map((v, i) => (
            <div key={v.path || v.url} className="space-y-2">
              {vids.length > 1 && <p className="text-xs font-semibold text-gray-600">{v === item.video ? 'Tu video' : `Video grupal${vids.length > 2 ? ` ${i + (item.video ? 0 : 1)}` : ''}`}</p>}
              <video src={v.url} controls playsInline preload="metadata" poster={i === 0 ? own[0]?.url : undefined}
                className="w-full max-h-[50dvh] rounded-2xl bg-black" />
              <MediaActions entry={v} title={title} onDownloaded={onDownloaded} />
            </div>
          ))}
          {vids.length > 0 && <p className="text-[11px] text-gray-400 -mt-1">"Descargar" guarda el video con la calidad original. WhatsApp lo comprime al mandarlo.</p>}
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
        .filter(r => r.item.video || (r.item.videos || []).length || (r.item.photos || []).length)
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
      const nVids = (item.video ? 1 : 0) + (item.videos || []).length;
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
            <p className="text-xs text-gray-500 mt-0.5">{item.eventTitle || meta.eventTitle || 'Muestra'} · {nVids ? `${nVids} video${nVids === 1 ? '' : 's'}` : ''}{nVids && nPhotos ? ' + ' : ''}{nPhotos ? `${nPhotos} foto${nPhotos === 1 ? '' : 's'}` : ''}</p>
            <span className="mt-2.5 block w-full text-center py-2.5 rounded-xl text-sm font-semibold text-white bg-[#993556]">Ver mi muestra</span>
          </div>
        </button>
      );
    })}
    {open && <MuestraViewer row={open} onClose={() => setOpen(null)} onDownloaded={() => markDownloaded(open)} />}
  </>);
};
