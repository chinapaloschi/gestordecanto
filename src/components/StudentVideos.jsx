// Videos para los alumnos, fuera de las muestras.
//
// El staff sube un video (clase, ensayo, devolución, una muestra ya editada…)
// con título, evento, fecha y descripción, y elige a qué alumnos va. El alumno
// lo ve en la pestaña "Videos" de su portal.
//
//   artifacts/{appId}/videoLibrary/{videoId}                -> la ficha completa (solo staff)
//   artifacts/{appId}/studentMedia/{studentId}/videos/{videoId} -> copia que lee cada alumno
//                                                              (y donde marca visto / descargado)
//   Storage: artifacts/{appId}/videosAlumnos/{videoId}/...
import React from 'react';
import { collection as fsCollection, doc, getDoc, onSnapshot, setDoc, updateDoc, deleteDoc, serverTimestamp, arrayUnion, arrayRemove, increment, writeBatch } from 'firebase/firestore';
import { ref as stRef, deleteObject } from 'firebase/storage';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { storage } from '../firebaseStorage.js';
import { Modal, ModalHeader } from './Modal.jsx';
import { appConfirm } from '../utils/dialogs.js';
import { getLocalToday } from '../utils/dateHelpers.js';
import { tokens, kindOf, guessType, fmtSize, fmtDate, uploadFile, PeoplePicker, MediaActions, matchParticipant } from './MuestraMedia.jsx';

const libPath = (appId) => `artifacts/${appId}/videoLibrary`;
const mirrorCol = (appId, sid) => `artifacts/${appId}/studentMedia/${sid}/videos`;
const mirrorPath = (appId, sid, vid) => `${mirrorCol(appId, sid)}/${vid}`;

// kind: 'video' (o sin kind, los primeros) | 'photo'
const CONTENT_KEYS = ['kind', 'title', 'event', 'date', 'description', 'video', 'photo', 'poster', 'hidden'];
const isPhoto = (v) => v?.kind === 'photo';
const mediaOf = (v) => (isPhoto(v) ? v.photo : v.video);
const thumbOf = (v) => (isPhoto(v) ? v.photo?.url : v.poster?.url);
const pickContent = (v) => Object.fromEntries(CONTENT_KEYS.filter(k => v[k] !== undefined).map(k => [k, v[k]]));

const baseName = (name = '') => name.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
// Palabras que aparecen en los nombres de archivo y no son nombres de alumnos.
const GENERIC = new Set(['portada', 'foto', 'video', 'cancion', 'solo', 'muestra', 'final', 'completo', 'clip', 'version', 'mejorada', 'copia', 'copy', 'tapa', 'cover', 'img', 'vid']);

// "Gala.mp4" -> la única alumna activa que se llama Gala. "Santiago y Julián.mp4" -> los dos.
// Si un nombre lo tienen dos alumnos, no adivina: queda para asignar a mano.
const matchStudents = (fileName, people) => {
  const full = matchParticipant(fileName, people);
  if (full) return [full.id];
  const parts = baseName(fileName).replace(/\(.*?\)/g, ' ').split(/\s+y\s+|,|&|\+/i);
  const out = [];
  for (const part of parts) {
    const T = tokens(part).filter(t => !GENERIC.has(t));
    if (!T.length) continue;
    const cands = people.filter(p => { const P = new Set(tokens(p.name)); return T.every(t => P.has(t)); });
    if (cands.length === 1 && !out.includes(cands[0].id)) out.push(cands[0].id);
  }
  return out;
};

// Una imagen es portada de un video si todas las palabras del nombre del
// video están en el nombre de la imagen ("Gala - portada.jpg" -> "Gala.mp4").
// Entre varias, prefiere la que dice "portada".
const coverScore = (imgName, vidName) => {
  const V = tokens(baseName(vidName)).filter(t => !GENERIC.has(t));
  const I = new Set(tokens(baseName(imgName)));
  if (!V.length || !V.every(t => I.has(t))) return 0;
  return 1 + (I.has('portada') ? 2 : 0) + (I.has('tapa') || I.has('cover') ? 1 : 0);
};

// Saca un cuadro del video para usarlo de portada cuando no hay foto.
const grabFrame = (file) => new Promise((resolve) => {
  let done = false;
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  const finish = (blob) => { if (done) return; done = true; try { URL.revokeObjectURL(url); } catch {} resolve(blob || null); };
  const timer = setTimeout(() => finish(null), 20000);
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  v.onerror = () => { clearTimeout(timer); finish(null); };
  v.onloadedmetadata = () => {
    const d = Number(v.duration) || 0;
    v.currentTime = d > 2 ? Math.min(Math.max(d * 0.35, 1), d - 0.5, 90) : 0;
  };
  v.onseeked = () => {
    try {
      const w = Math.min(1280, v.videoWidth || 1280);
      const h = Math.round(w * (v.videoHeight || 720) / (v.videoWidth || 1280));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(v, 0, 0, w, h);
      c.toBlob((b) => { clearTimeout(timer); finish(b); }, 'image/jpeg', 0.82);
    } catch { clearTimeout(timer); finish(null); }
  };
  v.src = url;
});

const notify = async (appId, ids, body) => {
  if (!ids.length) return 0;
  try {
    const fn = httpsCallable(getFunctions(), 'sendPushNotification');
    const r = await fn({ studentIds: ids, title: 'Estudio Sandra Paloschi 🎬', body, appId, url: `/#/checkin?a=${appId}` });
    return r.data?.sent || 0;
  } catch (e) { console.error('Push falló:', e); return 0; }
};

const safeName = (n) => n.replace(/[^\w.\-]+/g, '_');
const tsOf = (x) => (x?.toMillis ? x.toMillis() : Number(x) || 0);
const byDate = (a, b) => String(b.date || '').localeCompare(String(a.date || '')) || tsOf(b.createdAt) - tsOf(a.createdAt);

// =====================================================================
// ADMIN
// =====================================================================
export const StudentVideosModal = ({ isOpen, onClose, db, appId, students = [], showMessage }) => {
  const say = (t, k = 'success') => { try { showMessage && showMessage(t, k); } catch {} };
  const [withArchived, setWithArchived] = React.useState(false);
  const allPeople = React.useMemo(() => (students || [])
    .filter(s => s?.id && s.archivedReason !== 'limpieza (prueba)')
    .map(s => ({ id: s.id, name: (s.name || 'Sin nombre').trim(), archived: !!s.isArchived }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' })), [students]);
  const people = React.useMemo(() => allPeople.filter(p => withArchived || !p.archived), [allPeople, withArchived]);
  const nameOf = (id) => allPeople.find(p => p.id === id)?.name || 'Alumno borrado';

  const [videos, setVideos] = React.useState([]);
  React.useEffect(() => {
    if (!isOpen || !db || !appId) return;
    return onSnapshot(fsCollection(db, libPath(appId)),
      (s) => setVideos(s.docs.map(d => ({ id: d.id, ...d.data() })).sort(byDate)),
      (e) => console.error('videoLibrary', e));
  }, [isOpen, db, appId]);

  // ---------- carga ----------
  // Videos y fotos van a la misma cola. Una foto que se llama como un video
  // ("Gala - portada.jpg" / "Gala.mp4") es su portada; las demás son fotos
  // del evento.
  const [shared, setShared] = React.useState(() => ({ title: '', event: '', date: getLocalToday(), description: '' }));
  const [queue, setQueue] = React.useState([]);
  const [picking, setPicking] = React.useState(null);
  const [dragOver, setDragOver] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [doNotify, setDoNotify] = React.useState(true);
  const fileRef = React.useRef(null);

  const addFiles = (list) => {
    const arr = Array.from(list || []);
    if (!arr.length) return;
    const now = Date.now();
    const active = people.filter(p => !p.archived);
    const next = [];
    arr.forEach((file, i) => {
      const kind = kindOf(file);
      if (!kind) return;
      next.push({ key: `${now}_${i}_${file.name}`, file, kind, title: '', targets: matchStudents(file.name, active), status: 'pending', progress: 0, error: '' });
    });
    if (arr.length > next.length) say('Algunos archivos no son videos ni fotos y se dejaron afuera.', 'info');
    setQueue(q => [...q, ...next]);
  };
  const vidJobs = queue.filter(j => j.kind === 'video');
  // Portada de cada video: la foto con mejor puntaje para su nombre.
  const coverOf = React.useMemo(() => {
    const map = new Map();
    for (const v of vidJobs) {
      let best = null, score = 0;
      for (const c of queue) { if (c.kind !== 'photo') continue; const s = coverScore(c.file.name, v.file.name); if (s > score) { best = c; score = s; } }
      if (best) map.set(v.key, best);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue]);
  const coverKeys = new Set([...coverOf.values()].map(c => c.key));
  const isCover = (j) => coverKeys.has(j.key);
  const titleOf = (j) => j.title.trim() || shared.title.trim() || (j.kind === 'video' ? baseName(j.file.name) : '');
  const setJob = (key, patch) => setQueue(q => q.map(j => (j.key === key ? { ...j, ...patch } : j)));
  const items = queue.filter(j => !isCover(j));
  const pending = items.filter(j => j.status === 'pending' || j.status === 'error');
  const unassigned = pending.filter(j => !j.targets.length);
  const unassignedPhotos = unassigned.filter(j => j.kind === 'photo');
  const videoTargets = [...new Set(vidJobs.flatMap(j => j.targets))];

  const writeMirrors = async (vid, data, ids) => {
    for (let i = 0; i < ids.length; i += 400) {
      const batch = writeBatch(db);
      for (const sid of ids.slice(i, i + 400)) {
        batch.set(doc(db, mirrorPath(appId, sid, vid)), { ...pickContent(data), studentId: sid, videoId: vid, createdAt: data.createdAt || serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true });
      }
      await batch.commit();
    }
  };

  const uploadAll = async () => {
    if (!pending.length) return;
    if (unassigned.length) { say('Falta elegir a quién va cada archivo.', 'info'); return; }
    setBusy(true);
    const got = new Map(); // sid -> { v: [títulos], f: n }
    const ev = shared.event.trim(), date = shared.date || getLocalToday(), description = shared.description.trim();
    // Primero los videos, después las fotos.
    const order = [...pending.filter(j => j.kind === 'video'), ...pending.filter(j => j.kind === 'photo')];
    for (const job of order) {
      const vid = doc(fsCollection(db, libPath(appId))).id;
      const folder = `artifacts/${appId}/videosAlumnos/${vid}`;
      try {
        setJob(job.key, { status: 'uploading', progress: 0, error: '' });
        const fPath = `${folder}/${Date.now()}_${safeName(job.file.name)}`;
        const fUrl = await uploadFile(fPath, job.file, (p) => setJob(job.key, { progress: p * 0.95 }));
        const file = { url: fUrl, path: fPath, name: job.file.name, size: job.file.size, type: job.file.type || guessType(job.file.name) };
        let data;
        if (job.kind === 'photo') {
          data = { kind: 'photo', title: titleOf(job), event: ev, date, description, photo: file, poster: null, hidden: false, studentIds: job.targets };
        } else {
          let poster = null;
          const cov = coverOf.get(job.key);
          const coverFile = cov ? cov.file : await (async () => { const b = await grabFrame(job.file); return b ? new File([b], 'portada.jpg', { type: 'image/jpeg' }) : null; })();
          if (coverFile) {
            try {
              const pPath = `${folder}/portada_${Date.now()}_${safeName(coverFile.name)}`;
              poster = { url: await uploadFile(pPath, coverFile, () => {}), path: pPath };
            } catch (e) { console.warn('Portada no subida', e); }
          }
          data = { kind: 'video', title: titleOf(job), event: ev, date, description, video: file, poster, hidden: false, studentIds: job.targets };
        }
        await setDoc(doc(db, `${libPath(appId)}/${vid}`), { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        await writeMirrors(vid, data, job.targets);
        job.targets.forEach(sid => {
          const g = got.get(sid) || { v: [], f: 0 };
          if (job.kind === 'photo') g.f++; else g.v.push(data.title);
          got.set(sid, g);
        });
        setJob(job.key, { status: 'done', progress: 1 });
        const cov = coverOf.get(job.key); if (cov) setJob(cov.key, { status: 'done', progress: 1 });
      } catch (e) {
        console.error('Subida falló:', e);
        setJob(job.key, { status: 'error', error: e?.code || e?.message || 'Error' });
      }
    }
    if (doNotify && got.size) {
      // Una notificación por alumno.
      const groups = new Map();
      for (const [sid, g] of got) {
        const parts = [];
        if (g.v.length === 1 && !g.f) parts.push(`Tenés un video nuevo: ${g.v[0]}`);
        else {
          if (g.v.length) parts.push(`${g.v.length} video${g.v.length === 1 ? '' : 's'}`);
          if (g.f) parts.push(`${g.f} foto${g.f === 1 ? '' : 's'}`);
        }
        const body = parts[0].startsWith('Tenés') ? parts[0] : `Nuevo en tu portal: ${parts.join(' y ')}${ev ? ` de ${ev}` : ''}`;
        groups.set(body, [...(groups.get(body) || []), sid]);
      }
      let sent = 0;
      for (const [body, ids] of groups) sent += await notify(appId, ids, body);
      say(`Listo. Notificación enviada a ${sent} celular(es).`);
    } else say('Listo, ya lo pueden ver.');
    setBusy(false);
  };
  const clearDone = () => setQueue(q => q.filter(j => j.status !== 'done'));

  // ---------- lista / edición ----------
  const [open, setOpen] = React.useState(null);
  const [draft, setDraft] = React.useState(null);
  const [views, setViews] = React.useState({});
  const coverRef = React.useRef(null);
  const openVideo = (v) => {
    if (open === v.id) { setOpen(null); return; }
    setOpen(v.id);
    setDraft({ title: v.title || '', event: v.event || '', date: v.date || '', description: v.description || '' });
    setViews({});
    (v.studentIds || []).forEach(async (sid) => {
      try { const s = await getDoc(doc(db, mirrorPath(appId, sid, v.id))); setViews(p => ({ ...p, [sid]: s.exists() ? s.data() : null })); } catch {}
    });
  };
  const patchVideo = async (v, patch, msg) => {
    try {
      await updateDoc(doc(db, `${libPath(appId)}/${v.id}`), { ...patch, updatedAt: serverTimestamp() });
      for (const sid of v.studentIds || []) {
        await setDoc(doc(db, mirrorPath(appId, sid, v.id)), { ...pickContent(patch), updatedAt: serverTimestamp() }, { merge: true });
      }
      msg && say(msg);
    } catch (e) { console.error(e); say(`No se pudo: ${e.message}`, 'error'); }
  };
  const saveDraft = (v) => patchVideo(v, { title: draft.title.trim() || (isPhoto(v) ? '' : v.title), event: draft.event.trim(), date: draft.date || v.date, description: draft.description.trim() }, 'Guardado');
  const addStudents = async (v, ids) => {
    setPicking(null);
    const add = ids.filter(id => !(v.studentIds || []).includes(id));
    if (!add.length) return;
    try {
      await writeMirrors(v.id, v, add);
      await updateDoc(doc(db, `${libPath(appId)}/${v.id}`), { studentIds: arrayUnion(...add), updatedAt: serverTimestamp() });
      const sent = v.hidden ? 0 : await notify(appId, add, isPhoto(v) ? `Tenés una foto nueva${v.event ? ` de ${v.event}` : ''}` : `Tenés un video nuevo: ${v.title}`);
      say(`Agregado a ${add.length} alumno(s)${sent ? ` · ${sent} aviso(s) enviados` : ''}`);
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
  };
  const removeStudent = async (v, sid) => {
    if (!(await appConfirm(`¿Sacárselo a ${nameOf(sid)}? Deja de verlo en su portal.`))) return;
    try {
      await deleteDoc(doc(db, mirrorPath(appId, sid, v.id)));
      await updateDoc(doc(db, `${libPath(appId)}/${v.id}`), { studentIds: arrayRemove(sid), updatedAt: serverTimestamp() });
      say('Quitado');
    } catch (e) { console.error(e); say(`No se pudo: ${e.message}`, 'error'); }
  };
  const changeCover = async (v, file) => {
    if (!file) return;
    try {
      const pPath = `artifacts/${appId}/videosAlumnos/${v.id}/portada_${Date.now()}_${safeName(file.name)}`;
      const url = await uploadFile(pPath, file, () => {});
      const prev = v.poster?.path;
      await patchVideo(v, { poster: { url, path: pPath } }, 'Portada cambiada');
      if (prev) { try { await deleteObject(stRef(storage, prev)); } catch {} }
    } catch (e) { console.error(e); say(`No se pudo: ${e.message}`, 'error'); }
  };
  const removeVideo = async (v) => {
    if (!(await appConfirm(`¿Borrar ${isPhoto(v) ? 'esta foto' : `"${v.title}"`}? ${(v.studentIds || []).length} alumno(s) dejan de verla. No se puede deshacer.`))) return;
    try {
      for (const sid of v.studentIds || []) { try { await deleteDoc(doc(db, mirrorPath(appId, sid, v.id))); } catch {} }
      await deleteDoc(doc(db, `${libPath(appId)}/${v.id}`));
      for (const p of [mediaOf(v)?.path, v.poster?.path]) { if (p) { try { await deleteObject(stRef(storage, p)); } catch {} } }
      setOpen(null);
      say('Video borrado');
    } catch (e) { console.error(e); say(`No se pudo borrar: ${e.message}`, 'error'); }
  };

  const renderEdit = (v) => {
    const ids = v.studentIds || [];
    const seen = ids.filter(id => views[id]?.viewedAt).length;
    return (

                  <div className="px-3 pb-3 space-y-3">
                    {isPhoto(v)
                      ? <a href={v.photo?.url} target="_blank" rel="noreferrer"><img src={v.photo?.url} alt="" className="max-h-64 rounded-xl bg-gray-50" /></a>
                      : <video src={v.video?.url} poster={v.poster?.url} controls playsInline preload="metadata" className="w-full max-w-md rounded-xl bg-black" />}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <label className="text-xs text-gray-600">Título<input value={draft.title} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} className={input} /></label>
                      <label className="text-xs text-gray-600">Evento<input value={draft.event} list="sv-events" onChange={e => setDraft(d => ({ ...d, event: e.target.value }))} className={input} /></label>
                      <label className="text-xs text-gray-600">Fecha<input type="date" value={draft.date} onChange={e => setDraft(d => ({ ...d, date: e.target.value }))} className={input} /></label>
                      <label className="text-xs text-gray-600">Descripción<textarea rows={2} value={draft.description} onChange={e => setDraft(d => ({ ...d, description: e.target.value }))} className={input} /></label>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button onClick={() => saveDraft(v)} className="px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-[#993556]">Guardar cambios</button>
                      {!isPhoto(v) && <button onClick={() => coverRef.current?.click()} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-700 bg-gray-100">Cambiar portada</button>}
                      <input ref={coverRef} type="file" accept="image/*" className="hidden" onChange={e => { changeCover(v, e.target.files?.[0]); e.target.value = ''; }} />
                      <button onClick={() => patchVideo(v, { hidden: !v.hidden }, v.hidden ? 'Visible otra vez' : 'Oculto: los alumnos no lo ven')} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-700 bg-gray-100">{v.hidden ? 'Mostrar' : 'Ocultar'}</button>
                      <button onClick={() => removeVideo(v)} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-red-600 bg-red-50">Borrar</button>
                      <button onClick={() => setOpen(null)} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-500">Cerrar</button>
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold text-gray-500 mb-1">Lo ven ({ids.length}) · {seen} ya lo vieron</p>
                      <div className="flex flex-wrap gap-1.5">
                        {ids.map(sid => (
                          <span key={sid} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-gray-100 text-xs text-gray-800">
                            {nameOf(sid)}
                            <span className={`text-[10px] ${views[sid]?.viewedAt ? 'text-emerald-600' : 'text-gray-400'}`}>{views[sid]?.viewedAt ? `👁 ${views[sid]?.views || 1}${views[sid]?.downloadedAt ? ' ⬇' : ''}` : '·'}</span>
                            <button onClick={() => removeStudent(v, sid)} className="w-4 h-4 rounded-full text-gray-400 hover:text-red-600" aria-label="Quitar">✕</button>
                          </span>
                        ))}
                        <button onClick={() => setPicking(picking === `add:${v.id}` ? null : `add:${v.id}`)} className="px-2 py-0.5 rounded-full text-xs font-semibold text-[#993556] border border-[#993556]/30">+ Agregar alumnos</button>
                      </div>
                      {picking === `add:${v.id}` && (
                        <PeoplePicker people={people.filter(p => !ids.includes(p.id))} title={isPhoto(v) ? '¿A quién más se la mostrás?' : '¿A quién más se lo mostrás?'}
                          onCancel={() => setPicking(null)} onDone={(sel) => addStudents(v, sel)} />
                      )}
                    </div>
                  </div>
    );
  };
  // Borra varios de una (ej. todas las fotos de un evento).
  const removeMany = async (list, msg) => {
    if (!(await appConfirm(msg))) return;
    let n = 0;
    for (const v of list) {
      try {
        const ids = v.studentIds || [];
        for (let i = 0; i < ids.length; i += 400) {
          const b = writeBatch(db);
          ids.slice(i, i + 400).forEach(sid => b.delete(doc(db, mirrorPath(appId, sid, v.id))));
          await b.commit();
        }
        await deleteDoc(doc(db, `${libPath(appId)}/${v.id}`));
        for (const p of [mediaOf(v)?.path, v.poster?.path]) { if (p) { try { await deleteObject(stRef(storage, p)); } catch {} } }
        n++;
      } catch (e) { console.error(e); }
    }
    setOpen(null);
    say(`${n} borrado(s)`);
  };
  const eventGroups = React.useMemo(() => {
    const gs = [];
    for (const v of videos) {
      const k = v.event || 'Sin evento';
      let g = gs.find(x => x.k === k);
      if (!g) { g = { k, items: [] }; gs.push(g); }
      g.items.push(v);
    }
    return gs;
  }, [videos]);
  const eventOptions = React.useMemo(() => [...new Set(videos.map(v => v.event).filter(Boolean))], [videos]);
  if (!isOpen) return null;
  const input = 'w-full px-3 py-2 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:border-[#993556]';

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" footer={<></>}>
      <ModalHeader icon="🎬" title="Videos y fotos para alumnos" subtitle="Por evento: clases, ensayos, devoluciones, muestras… cada alumno los ve en la pestaña Videos de su portal" />
      <div className="py-3 space-y-4">

        {/* ---- Subir ---- */}
        <div className="rounded-2xl border border-gray-100 bg-gray-50 p-3 sm:p-4 space-y-3">
          <p className="text-[11px] font-bold uppercase tracking-widest text-gray-400">Subir videos y fotos</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="text-xs text-gray-600">Título
              <input value={shared.title} onChange={e => setShared(s => ({ ...s, title: e.target.value }))} placeholder="ej. Tu canción en la muestra" className={input} />
              <span className="text-[10px] text-gray-400">Si lo dejás vacío, usa el nombre del archivo. Cada video se puede cambiar abajo.</span>
            </label>
            <label className="text-xs text-gray-600">Evento
              <input value={shared.event} onChange={e => setShared(s => ({ ...s, event: e.target.value }))} list="sv-events" placeholder="ej. Muestra por streaming 2026" className={input} />
              <datalist id="sv-events">{eventOptions.map(o => <option key={o} value={o} />)}</datalist>
            </label>
            <label className="text-xs text-gray-600">Fecha
              <input type="date" value={shared.date} onChange={e => setShared(s => ({ ...s, date: e.target.value }))} className={input} />
            </label>
            <label className="text-xs text-gray-600 sm:row-span-1">Descripción (opcional)
              <textarea value={shared.description} onChange={e => setShared(s => ({ ...s, description: e.target.value }))} rows={2} placeholder="Unas palabras para el alumno" className={input} />
            </label>
          </div>

          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer?.files); }}
            onClick={() => fileRef.current?.click()}
            className={`cursor-pointer rounded-2xl border-2 border-dashed p-4 text-center transition ${dragOver ? 'border-[#993556] bg-rose-50' : 'border-gray-300 hover:border-[#993556]/60 bg-white'}`}>
            <div className="text-2xl">⬆️</div>
            <p className="text-sm font-semibold text-gray-800 mt-1">Arrastrá videos y fotos del evento, todos juntos</p>
            <p className="text-[11px] text-gray-500 mt-0.5">Si el archivo se llama como el alumno ("Gala.mp4", "Santiago y Julián.mp4") se asigna solo. Una foto con el mismo nombre que un video ("Gala - portada.jpg") queda de portada; las demás fotos quedan como fotos del evento.</p>
            <input ref={fileRef} type="file" multiple accept="video/*,image/*" className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
          </div>

          {queue.length > 0 && (
            <div className="rounded-2xl border border-gray-100 bg-white overflow-hidden">
              <div className="flex items-center justify-between px-3 py-2 border-b border-gray-100">
                <p className="text-[11px] font-bold uppercase tracking-widest text-gray-400">
                  {items.filter(j => j.kind === 'video').length} video(s) · {items.filter(j => j.kind === 'photo').length} foto(s) · {items.filter(j => j.status === 'done').length}/{items.length} subidos
                  {unassigned.length > 0 && <span className="ml-2 normal-case tracking-normal text-amber-700">· {unassigned.length} sin alumno</span>}
                </p>
                {!busy && <button onClick={clearDone} className="text-[11px] font-semibold text-gray-500 hover:text-gray-800">Limpiar subidos</button>}
              </div>
              {unassignedPhotos.length > 0 && !busy && (
                <div className="px-3 py-2 bg-amber-50 border-b border-amber-100 text-xs text-amber-800">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex-1">{unassignedPhotos.length} foto(s) sin alumno. ¿Para quién son?</span>
                    {videoTargets.length > 0 && (
                      <button onClick={() => setQueue(q => q.map(j => (unassignedPhotos.some(u => u.key === j.key) ? { ...j, targets: videoTargets } : j)))}
                        className="px-2 py-1 rounded-lg bg-white border border-amber-300 font-semibold">Los mismos de los videos ({videoTargets.length})</button>
                    )}
                    <button onClick={() => setPicking(picking === 'bulk' ? null : 'bulk')} className="px-2 py-1 rounded-lg bg-white border border-amber-300 font-semibold">Elegir alumnos ▾</button>
                  </div>
                  {picking === 'bulk' && (
                    <PeoplePicker people={people} title="¿Quiénes ven estas fotos?" onCancel={() => setPicking(null)}
                      onDone={(ids) => { setQueue(q => q.map(j => (unassignedPhotos.some(u => u.key === j.key) ? { ...j, targets: ids } : j))); setPicking(null); }} />
                  )}
                </div>
              )}
              <div className="max-h-[28rem] overflow-y-auto divide-y divide-gray-50">
                {items.map(j => {
                  const cov = coverOf.get(j.key);
                  const editable = j.status === 'pending' || j.status === 'error';
                  return (
                    <div key={j.key} className="px-3 py-2 text-xs space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="w-5 text-center">{j.kind === 'photo' ? '🖼️' : '🎬'}</span>
                        <input value={j.title} disabled={!editable} onChange={e => setJob(j.key, { title: e.target.value })} placeholder={titleOf({ ...j, title: '' }) || 'Título (opcional)'}
                          className="flex-1 min-w-[160px] px-2 py-1 rounded-lg border border-gray-200 text-xs disabled:bg-gray-50" />
                        {editable ? (
                          <button onClick={() => setPicking(picking === j.key ? null : j.key)}
                            className={`max-w-[200px] truncate px-2 py-1 rounded-lg border text-xs ${j.targets.length ? 'border-gray-200 text-gray-700' : 'border-amber-400 bg-amber-50 text-amber-800 font-semibold'}`}>
                            {j.targets.length ? `${j.targets.length === 1 ? nameOf(j.targets[0]) : `${j.targets.length} alumnos`} ✎` : '¿Para quién? ▾'}
                          </button>
                        ) : <span className="text-gray-500 truncate max-w-[200px]">{j.targets.map(nameOf).join(', ')}</span>}
                        <span className="w-24 text-right">
                          {j.status === 'uploading' && (
                            <span className="inline-flex items-center gap-1.5 w-full">
                              <span className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden"><span className="block h-full bg-[#993556]" style={{ width: `${Math.round(j.progress * 100)}%` }} /></span>
                              <span className="tabular-nums text-gray-600">{Math.round(j.progress * 100)}%</span>
                            </span>
                          )}
                          {j.status === 'done' && <span className="text-emerald-600 font-semibold">✓ Listo</span>}
                          {j.status === 'pending' && <span className="text-gray-400">Para subir</span>}
                          {j.status === 'error' && <span className="text-red-600 font-semibold" title={j.error}>Falló</span>}
                        </span>
                        {editable && !busy && <button onClick={() => setQueue(q => q.filter(x => x.key !== j.key))} className="text-gray-300 hover:text-red-600" aria-label="Quitar">✕</button>}
                      </div>
                      <p className="pl-7 text-[11px] text-gray-400 truncate">{j.file.name} · {fmtSize(j.file.size)}{j.kind === 'video' ? ` · Portada: ${cov ? cov.file.name : 'un cuadro del video'}` : ''}</p>
                      {picking === j.key && (
                        <PeoplePicker people={people} value={j.targets} title="¿Qué alumnos lo ven?"
                          onCancel={() => setPicking(null)} onDone={(ids) => { setJob(j.key, { targets: ids }); setPicking(null); }} />
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-3 px-3 py-2.5 border-t border-gray-100">
                <label className="flex items-center gap-1.5 text-xs text-gray-700 flex-1">
                  <input type="checkbox" checked={doNotify} onChange={e => setDoNotify(e.target.checked)} className="accent-[#993556]" />
                  Avisarles con una notificación
                </label>
                <button onClick={uploadAll} disabled={busy || !pending.length || unassigned.length > 0}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#993556] hover:bg-[#72243E] disabled:opacity-40">
                  {busy ? 'Subiendo… no cierres esta ventana' : `Subir y publicar (${pending.length})`}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ---- Subidos, agrupados por evento ---- */}
        <div className="rounded-2xl border border-gray-100 bg-white overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b border-gray-100">
            <p className="text-[11px] font-bold uppercase tracking-widest text-gray-400">Subidos · {videos.filter(v => !isPhoto(v)).length} videos · {videos.filter(isPhoto).length} fotos</p>
            <label className="flex items-center gap-1.5 text-[11px] text-gray-500">
              <input type="checkbox" checked={withArchived} onChange={e => setWithArchived(e.target.checked)} className="accent-[#993556]" />
              Mostrar alumnos archivados para elegir
            </label>
          </div>
          {videos.length === 0 && <p className="p-4 text-xs text-gray-400 text-center">Todavía no subiste nada.</p>}
          {eventGroups.map(g => {
            const vids = g.items.filter(v => !isPhoto(v));
            const photos = g.items.filter(isPhoto);
            const openPhoto = photos.find(p => p.id === open);
            return (
              <div key={g.k} className="border-b border-gray-100 last:border-b-0">
                <p className="px-3 pt-3 pb-1 text-xs font-bold text-[#72243E]">{g.k} <span className="font-normal text-gray-400">· {vids.length} video(s) · {photos.length} foto(s)</span></p>
                {vids.map(v => {
                  const ids = v.studentIds || [];
                  return (
                    <div key={v.id}>
                      <button onClick={() => openVideo(v)} className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-gray-50">
                        <span className="w-16 h-10 rounded-lg overflow-hidden bg-[#72243E] flex-shrink-0 grid place-items-center text-white text-xs">
                          {v.poster?.url ? <img src={v.poster.url} alt="" className="w-full h-full object-cover" loading="lazy" /> : '▶'}
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className="block truncate text-sm font-semibold text-gray-900">{v.title}</span>
                          <span className="block truncate text-[11px] text-gray-500">{fmtDate(v.date)} · {ids.length === 1 ? nameOf(ids[0]) : `${ids.length} alumnos`}</span>
                        </span>
                        {v.hidden && <span className="text-[10px] font-bold text-gray-500 bg-gray-100 px-2 py-0.5 rounded-full">Oculto</span>}
                      </button>
                      {open === v.id && draft && renderEdit(v)}
                    </div>
                  );
                })}
                {photos.length > 0 && (
                  <div className="px-3 pb-3 pt-1">
                    <div className="flex items-center justify-between mb-1.5">
                      <p className="text-[11px] font-semibold text-gray-500">Fotos · tocá una para editarla</p>
                      <button onClick={() => removeMany(photos, `¿Borrar las ${photos.length} fotos de "${g.k}"? Los alumnos dejan de verlas. No se puede deshacer.`)} className="text-[11px] font-semibold text-red-600">Borrar todas</button>
                    </div>
                    <div className="grid grid-cols-6 sm:grid-cols-10 gap-1">
                      {photos.map(p => (
                        <button key={p.id} onClick={() => openVideo(p)} className={`relative aspect-square rounded-lg overflow-hidden bg-gray-100 ${open === p.id ? 'ring-2 ring-[#993556]' : ''}`}>
                          <img src={p.photo?.url} alt="" loading="lazy" className={`w-full h-full object-cover ${p.hidden ? 'opacity-40' : ''}`} />
                          <span className="absolute bottom-0 right-0 text-[9px] font-bold bg-white/90 text-gray-700 px-1 rounded-tl">{(p.studentIds || []).length}</span>
                        </button>
                      ))}
                    </div>
                    {openPhoto && draft && renderEdit(openPhoto)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="text-[11px] text-gray-400">Recomendado: MP4 (H.264). El alumno lo puede ver, descargar en calidad original o compartir. Los videos de las muestras siguen cargándose desde cada muestra; este lugar es para todo lo demás (o para muestras ya editadas).</p>
      </div>
    </Modal>
  );
};

// =====================================================================
// PORTAL DEL ALUMNO
// =====================================================================
// preview = "ver como alumno": muestra también los ocultos y no cuenta como visto.
export const useStudentVideos = (db, appId, studentId, preview = false) => {
  const [rows, setRows] = React.useState([]);
  React.useEffect(() => {
    if (!db || !appId || !studentId) { setRows([]); return; }
    return onSnapshot(fsCollection(db, mirrorCol(appId, studentId)),
      (s) => setRows(s.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => mediaOf(r)?.url && (preview || !r.hidden)).sort(byDate)),
      (e) => { console.warn('studentVideos', e); setRows([]); });
  }, [db, appId, studentId, preview]);
  return rows;
};

const VideoViewer = ({ v, onClose, onDownloaded }) => (
  <Modal isOpen onClose={onClose} size="md" footer={<></>}>
    <div className="space-y-3 pt-6 sm:pt-0">
      <div>
        {v.event && <p className="text-[11px] font-bold uppercase tracking-widest text-[#993556]">{v.event}</p>}
        <p className="text-lg font-semibold text-gray-900 leading-tight">{v.title}</p>
        {v.date && <p className="text-xs text-gray-500">{fmtDate(v.date)}</p>}
      </div>
      <video src={v.video.url} poster={v.poster?.url} controls playsInline preload="metadata" className="w-full max-h-[55dvh] rounded-2xl bg-black" />
      {v.description && <p className="text-sm text-gray-700 whitespace-pre-line">{v.description}</p>}
      <MediaActions entry={v.video} title={v.title} onDownloaded={onDownloaded} />
      <p className="text-[11px] text-gray-400 -mt-1">"Descargar" guarda el video con la calidad original. WhatsApp lo comprime al mandarlo.</p>
    </div>
  </Modal>
);

// Fotos de un evento, de a una, con anterior / siguiente (y deslizando).
const PhotoViewer = ({ list, index, onIndex, onClose, onDownloaded }) => {
  const p = list[index];
  const touch = React.useRef(null);
  const go = (d) => onIndex((index + d + list.length) % list.length);
  React.useEffect(() => {
    const k = (e) => { if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, list.length]);
  if (!p) return null;
  const name = p.title || p.event || 'Foto';
  return (
    <Modal isOpen onClose={onClose} size="md" footer={<></>}>
      <div className="space-y-3 pt-6 sm:pt-0">
        <div className="flex items-end gap-2">
          <div className="flex-1 min-w-0">
            {p.event && <p className="text-[11px] font-bold uppercase tracking-widest text-[#993556] truncate">{p.event}</p>}
            {p.title && <p className="text-base font-semibold text-gray-900 leading-tight">{p.title}</p>}
          </div>
          {list.length > 1 && <span className="text-xs text-gray-400 tabular-nums">{index + 1} / {list.length}</span>}
        </div>
        <div className="relative select-none"
          onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
          onTouchEnd={(e) => { const x0 = touch.current; touch.current = null; if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); }}>
          <img src={p.photo.url} alt="" className="w-full max-h-[60dvh] object-contain rounded-xl bg-gray-50" />
          {list.length > 1 && (<>
            <button onClick={() => go(-1)} className="absolute left-1 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white/85 text-gray-800 text-lg shadow" aria-label="Anterior">‹</button>
            <button onClick={() => go(1)} className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white/85 text-gray-800 text-lg shadow" aria-label="Siguiente">›</button>
          </>)}
        </div>
        {p.description && <p className="text-sm text-gray-700 whitespace-pre-line">{p.description}</p>}
        <MediaActions key={p.id} entry={p.photo} title={name} onDownloaded={() => onDownloaded(p)} />
      </div>
    </Modal>
  );
};

const groupByEvent = (rows) => {
  const groups = [];
  for (const v of rows) {
    const k = v.event || 'Otros';
    let g = groups.find(x => x.k === k);
    if (!g) { g = { k, date: v.date, vids: [], photos: [] }; groups.push(g); }
    (isPhoto(v) ? g.photos : g.vids).push(v);
  }
  return groups;
};

export const StudentVideosList = ({ db, appId, studentId, rows, preview = false, openId = null, onOpened }) => {
  const [open, setOpen] = React.useState(null);
  const [photoAt, setPhotoAt] = React.useState(null); // { k, i }
  const docRef = (v) => doc(db, mirrorPath(appId, studentId, v.id));
  const seen = (v) => {
    if (preview) return;
    updateDoc(docRef(v), { ...(v.viewedAt ? {} : { viewedAt: serverTimestamp() }), lastViewedAt: serverTimestamp(), views: increment(1) })
      .catch(e => console.warn('No se pudo marcar visto', e));
  };
  const show = (v) => { setOpen(v); seen(v); };
  const downloaded = (v) => { if (!preview) updateDoc(docRef(v), { downloadedAt: serverTimestamp() }).catch(() => {}); };

  // Las fotos cuentan como vistas cuando el alumno entra a la pestaña.
  const markedRef = React.useRef(new Set());
  React.useEffect(() => {
    if (preview) return;
    rows.filter(r => isPhoto(r) && !r.viewedAt && !markedRef.current.has(r.id)).forEach(r => {
      markedRef.current.add(r.id);
      updateDoc(docRef(r), { viewedAt: serverTimestamp(), lastViewedAt: serverTimestamp(), views: increment(1) }).catch(() => {});
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, preview]);

  React.useEffect(() => {
    if (!openId) return;
    const v = rows.find(r => r.id === openId);
    if (v && !isPhoto(v)) { show(v); onOpened && onOpened(); }
    else if (v) onOpened && onOpened();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, rows]);

  const groups = groupByEvent(rows);
  if (!rows.length) return <p className="text-sm text-gray-400 text-center py-8">Todavía no hay videos ni fotos para vos.</p>;
  const pg = photoAt && groups.find(g => g.k === photoAt.k);
  return (<>
    {groups.map(g => (
      <div key={g.k} className="space-y-2">
        <div className="px-1">
          <p className="text-[11px] font-bold uppercase tracking-widest text-[#993556]">{g.k}</p>
          {g.date && <p className="text-[11px] text-gray-400">{fmtDate(g.date)}</p>}
        </div>
        {g.vids.map(v => (
          <button key={v.id} onClick={() => show(v)}
            className={`w-full text-left rounded-3xl overflow-hidden bg-white ${!v.viewedAt && !preview ? 'border-2 border-[#993556]' : 'border border-gray-100'}`}>
            <div className="relative aspect-video bg-[#72243E] grid place-items-center">
              {v.poster?.url && <img src={v.poster.url} alt="" className="absolute inset-0 w-full h-full object-cover" loading="lazy" />}
              <span className="relative w-12 h-12 rounded-full bg-white/90 grid place-items-center text-[#993556] text-xl pl-0.5">▶</span>
              {!v.viewedAt && !preview && <span className="absolute top-2 left-2 text-[11px] font-bold bg-amber-300 text-amber-900 px-2 py-0.5 rounded-full">Nuevo</span>}
              {v.hidden && <span className="absolute top-2 right-2 text-[11px] font-bold bg-white text-gray-700 px-2 py-0.5 rounded-full">Oculto</span>}
            </div>
            <div className="p-3.5">
              <p className="text-sm font-semibold text-gray-900">{v.title}</p>
              {v.description && <p className="text-xs text-gray-600 mt-1 line-clamp-2">{v.description}</p>}
            </div>
          </button>
        ))}
        {g.photos.length > 0 && (
          <div className="rounded-3xl bg-white border border-gray-100 p-2.5">
            <p className="text-xs font-semibold text-gray-600 mb-1.5 px-1">Fotos ({g.photos.length}) · tocá una para verla en grande</p>
            <div className="grid grid-cols-3 gap-1.5">
              {g.photos.map((p, i) => (
                <button key={p.id} onClick={() => setPhotoAt({ k: g.k, i })} className="relative aspect-square rounded-xl overflow-hidden bg-gray-100">
                  <img src={p.photo.url} alt="" loading="lazy" className="w-full h-full object-cover" />
                  {p.hidden && <span className="absolute top-1 right-1 text-[9px] font-bold bg-white/90 text-gray-700 px-1.5 rounded">Oculta</span>}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    ))}
    {open && <VideoViewer v={open} onClose={() => setOpen(null)} onDownloaded={() => downloaded(open)} />}
    {pg && <PhotoViewer list={pg.photos} index={Math.min(photoAt.i, pg.photos.length - 1)} onIndex={(i) => setPhotoAt({ k: pg.k, i })}
      onClose={() => setPhotoAt(null)} onDownloaded={downloaded} />}
  </>);
};

// Aviso en Inicio cuando hay videos o fotos sin ver.
export const NewVideosCard = ({ rows, onOpen }) => {
  const fresh = rows.filter(r => !r.viewedAt && !r.hidden);
  if (!fresh.length) return null;
  const vids = fresh.filter(r => !isPhoto(r)), nPh = fresh.length - vids.length;
  const one = vids.length === 1 && !nPh ? vids[0] : null;
  const parts = [vids.length ? `${vids.length} video${vids.length === 1 ? '' : 's'}` : '', nPh ? `${nPh} foto${nPh === 1 ? '' : 's'}` : ''].filter(Boolean);
  const events = [...new Set(fresh.map(r => r.event).filter(Boolean))];
  const thumb = thumbOf(vids[0] || fresh[0]);
  return (
    <button onClick={() => onOpen(one ? one.id : null)} className="w-full text-left rounded-3xl overflow-hidden bg-white border-2 border-[#993556] flex items-stretch">
      <span className="relative w-28 flex-shrink-0 bg-[#72243E] grid place-items-center">
        {thumb && <img src={thumb} alt="" className="absolute inset-0 w-full h-full object-cover opacity-90" loading="lazy" />}
        <span className="relative w-9 h-9 rounded-full bg-white/90 grid place-items-center text-[#993556] pl-0.5">{vids.length ? '▶' : '🖼'}</span>
      </span>
      <span className="flex-1 p-3.5">
        <span className="block text-sm font-semibold text-gray-900">{one ? 'Tenés un video nuevo 🎬' : `Tenés ${parts.join(' y ')} nuev${nPh === 1 && !vids.length ? 'a' : 'os'} 🎬`}</span>
        <span className="block text-xs text-gray-500 mt-0.5 line-clamp-2">{one ? [one.title, one.event].filter(Boolean).join(' · ') : (events.join(' · ') || 'Están en la pestaña Videos')}</span>
        <span className="block text-xs font-semibold text-[#993556] mt-1.5">{one ? 'Verlo ›' : 'Ver ›'}</span>
      </span>
    </button>
  );
};

// Resumen en la ficha del alumno (admin).
export const StudentVideosSummary = ({ db, appId, studentId }) => {
  const rows = useStudentVideos(db, appId, studentId, true);
  if (!rows.length) return null;
  const groups = groupByEvent(rows);
  return (
    <div className="mt-3 rounded-xl border border-gray-100 bg-white p-3">
      <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-1.5">Videos y fotos</p>
      {groups.map(g => (
        <div key={g.k} className="py-1">
          <p className="text-xs font-semibold text-gray-800">{g.k} <span className="font-normal text-gray-400">{fmtDate(g.date)}</span></p>
          {g.vids.map(r => (
            <div key={r.id} className="flex flex-wrap items-center gap-2 text-xs pl-2">
              <span className="text-gray-700">🎬 {r.title}</span>
              {r.hidden && <span className="text-gray-500">· oculto</span>}
              <span className={r.viewedAt ? 'text-emerald-600 font-semibold' : 'text-gray-400'}>{r.viewedAt ? `· visto ${r.views || 1}×` : '· todavía no lo vio'}</span>
              <a href={r.video.url} target="_blank" rel="noreferrer" className="text-[#993556] font-semibold underline">Ver</a>
            </div>
          ))}
          {g.photos.length > 0 && <p className="text-xs text-gray-600 pl-2">🖼️ {g.photos.length} foto(s){g.photos.some(p => p.viewedAt) ? ' · ya las vio' : ' · todavía no las vio'}</p>}
        </div>
      ))}
    </div>
  );
};
