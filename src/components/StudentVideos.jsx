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
const CONTENT_KEYS = ['kind', 'title', 'event', 'eventId', 'eventDescription', 'date', 'description', 'video', 'photo', 'poster', 'hidden'];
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
// ADMIN: por eventos
// =====================================================================
// 1) Creás el evento (nombre, fecha, descripción).
// 2) Entrás y subís todos los videos y fotos juntos (sin elegir alumnos).
// 3) Etiquetás a los alumnos en cada archivo. Recién ahí lo ven en su portal.
// 4) "Avisar" les manda una notificación a los que tienen material nuevo.
const evPath = (appId) => `artifacts/${appId}/videoEvents`;
const isCoverName = (n) => /portada|tapa|cover/i.test(n || '');

// Sugerencias por nombre de archivo: nombre completo entre todos (activos y
// archivados); nombre de pila solo entre los activos.
const suggestFor = (fileName, allPeople) => {
  const full = matchStudents(fileName, allPeople);
  if (full.length) return full;
  return matchStudents(fileName, allPeople.filter(p => !p.archived));
};

export const StudentVideosModal = ({ isOpen, onClose, db, appId, students = [], showMessage }) => {
  const say = (t, k = 'success') => { try { showMessage && showMessage(t, k); } catch {} };
  const allPeople = React.useMemo(() => (students || [])
    .filter(s => s?.id && s.archivedReason !== 'limpieza (prueba)')
    .map(s => ({ id: s.id, name: (s.name || 'Sin nombre').trim(), archived: !!s.isArchived }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' })), [students]);

  const [events, setEvents] = React.useState([]);
  const [items, setItems] = React.useState([]);
  const [current, setCurrent] = React.useState(null);
  React.useEffect(() => {
    if (!isOpen || !db || !appId) return;
    const u1 = onSnapshot(fsCollection(db, evPath(appId)),
      (s) => setEvents(s.docs.map(d => ({ id: d.id, ...d.data() })).sort(byDate)), (e) => console.error('videoEvents', e));
    const u2 = onSnapshot(fsCollection(db, libPath(appId)),
      (s) => setItems(s.docs.map(d => ({ id: d.id, ...d.data() }))), (e) => console.error('videoLibrary', e));
    return () => { u1(); u2(); };
  }, [isOpen, db, appId]);

  if (!isOpen) return null;
  const ev = events.find(e => e.id === current);
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="3xl" footer={<></>}>
      {ev
        ? <EventDetail db={db} appId={appId} ev={ev} items={items.filter(i => i.eventId === ev.id).sort((a, b) => tsOf(a.createdAt) - tsOf(b.createdAt))}
            allPeople={allPeople} say={say} onBack={() => setCurrent(null)} />
        : <EventsHome db={db} appId={appId} events={events} items={items} say={say} onOpen={setCurrent} />}
    </Modal>
  );
};

const inputCls = 'w-full px-3 py-2 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:border-[#993556]';

const EventsHome = ({ db, appId, events, items, say, onOpen }) => {
  const [form, setForm] = React.useState(null);
  const create = async () => {
    const name = (form?.name || '').trim();
    if (!name) { say('Poné el nombre del evento.', 'info'); return; }
    try {
      const ref = doc(fsCollection(db, evPath(appId)));
      await setDoc(ref, { name, date: form.date || getLocalToday(), description: (form.description || '').trim(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      setForm(null);
      onOpen(ref.id);
    } catch (e) { console.error(e); say(`No se pudo crear: ${e.message}`, 'error'); }
  };
  return (<>
    <ModalHeader icon="🎬" title="Videos y fotos para alumnos" subtitle="Creá el evento, subí todo y etiquetá a cada alumno: lo ve en la pestaña Videos de su portal" />
    <div className="py-3 space-y-4">
      {form ? (
        <div className="rounded-2xl border border-[#993556]/30 bg-rose-50/40 p-3 sm:p-4 space-y-2">
          <p className="text-[11px] font-bold uppercase tracking-widest text-[#72243E]">Nuevo evento</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="text-xs text-gray-600">Nombre del evento
              <input autoFocus value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="ej. Muestra por streaming 2026" className={inputCls} />
            </label>
            <label className="text-xs text-gray-600">Fecha
              <input type="date" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} className={inputCls} />
            </label>
          </div>
          <label className="block text-xs text-gray-600">Descripción (opcional, la ven los alumnos)
            <textarea rows={2} value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder="ej. ¡Gracias por esta muestra hermosa! Acá están tus videos y fotos." className={inputCls} />
          </label>
          <div className="flex justify-end gap-2">
            <button onClick={() => setForm(null)} className="px-3 py-2 rounded-xl text-xs font-semibold text-gray-600">Cancelar</button>
            <button onClick={create} className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#993556] hover:bg-[#72243E]">Crear y empezar a subir</button>
          </div>
        </div>
      ) : (
        <button onClick={() => setForm({ name: '', date: getLocalToday(), description: '' })}
          className="w-full rounded-2xl border-2 border-dashed border-[#993556]/40 hover:border-[#993556] bg-white p-4 text-sm font-bold text-[#993556]">
          + Nuevo evento
        </button>
      )}

      {events.length === 0 && !form && <p className="text-xs text-gray-400 text-center py-4">Todavía no hay eventos. Creá el primero para subir sus videos y fotos.</p>}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {events.map(e => {
          const its = items.filter(i => i.eventId === e.id);
          const nV = its.filter(i => !isPhoto(i)).length, nF = its.length - nV;
          const untagged = its.filter(i => !(i.studentIds || []).length).length;
          const people = new Set(its.flatMap(i => i.studentIds || [])).size;
          const cover = its.find(i => !isPhoto(i) && i.poster?.url)?.poster?.url || its.find(isPhoto)?.photo?.url;
          return (
            <button key={e.id} onClick={() => onOpen(e.id)} className="text-left rounded-2xl overflow-hidden bg-white border border-gray-100 hover:border-[#993556]/40 hover:shadow-sm transition">
              <div className="relative h-28 bg-[#72243E]">
                {cover && <img src={cover} alt="" className="absolute inset-0 w-full h-full object-cover opacity-90" loading="lazy" />}
                {untagged > 0 && <span className="absolute top-2 left-2 text-[11px] font-bold bg-amber-300 text-amber-900 px-2 py-0.5 rounded-full">{untagged} sin etiquetar</span>}
              </div>
              <div className="p-3">
                <p className="text-sm font-semibold text-gray-900 truncate">{e.name}</p>
                <p className="text-[11px] text-gray-500">{fmtDate(e.date)} · {nV} video(s) · {nF} foto(s) · {people} alumno(s)</p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  </>);
};

const Tile = ({ it, selected, onToggle, onOpen, nameOf, active }) => {
  const ids = it.studentIds || [];
  const sug = (it.suggestedIds || []).filter(id => !ids.includes(id));
  return (
    <div className={`relative rounded-xl overflow-hidden bg-white border ${active ? 'border-[#993556] ring-2 ring-[#993556]/30' : selected ? 'border-[#993556]' : 'border-gray-100'}`}>
      <button onClick={onOpen} className="relative block w-full aspect-video bg-[#72243E]">
        {thumbOf(it) && <img src={thumbOf(it)} alt="" loading="lazy" className={`absolute inset-0 w-full h-full object-cover ${it.hidden ? 'opacity-40' : ''}`} />}
        {!isPhoto(it) && <span className="absolute inset-0 grid place-items-center"><span className="w-8 h-8 rounded-full bg-white/90 grid place-items-center text-[#993556] text-sm pl-0.5">▶</span></span>}
        {it.hidden && <span className="absolute bottom-1 left-1 text-[9px] font-bold bg-white/90 text-gray-700 px-1.5 rounded">Oculto</span>}
      </button>
      <label className="absolute top-1.5 left-1.5 w-6 h-6 rounded-md bg-white/90 grid place-items-center cursor-pointer shadow-sm">
        <input type="checkbox" checked={selected} onChange={onToggle} className="accent-[#993556]" />
      </label>
      <div className="px-2 py-1.5 min-h-[2.5rem]">
        <p className="text-[11px] font-semibold text-gray-800 truncate" title={mediaOf(it)?.name}>{it.title || baseName(mediaOf(it)?.name || '')}</p>
        {ids.length ? (
          <p className="text-[11px] text-[#72243E] truncate" title={ids.map(nameOf).join(', ')}>🏷 {ids.map(nameOf).join(', ')}</p>
        ) : sug.length ? (
          <p className="text-[11px] text-amber-700 truncate">¿{sug.map(nameOf).join(', ')}?</p>
        ) : <p className="text-[11px] text-gray-400">Sin etiquetar</p>}
      </div>
    </div>
  );
};

const EventDetail = ({ db, appId, ev, items, allPeople, say, onBack }) => {
  const [withArchived, setWithArchived] = React.useState(false);
  const people = allPeople.filter(p => withArchived || !p.archived);
  const nameOf = (id) => allPeople.find(p => p.id === id)?.name || 'Alumno borrado';
  const [edit, setEdit] = React.useState(null);
  const [uploads, setUploads] = React.useState([]);
  const [dragOver, setDragOver] = React.useState(false);
  const [sel, setSel] = React.useState(() => new Set());
  const [filter, setFilter] = React.useState('todos');
  const [picking, setPicking] = React.useState(null);
  const [open, setOpen] = React.useState(null);
  const [views, setViews] = React.useState({});
  const [busy, setBusy] = React.useState(false);
  const fileRef = React.useRef(null);
  const coverRef = React.useRef(null);
  const runningRef = React.useRef(false);

  const evData = { eventId: ev.id, event: ev.name, eventDescription: ev.description || '', date: ev.date };

  // ---------- etiquetas ----------
  const writeMirrors = async (it, ids) => {
    for (let i = 0; i < ids.length; i += 400) {
      const batch = writeBatch(db);
      for (const sid of ids.slice(i, i + 400)) {
        batch.set(doc(db, mirrorPath(appId, sid, it.id)), { ...pickContent({ ...it, ...evData }), studentId: sid, videoId: it.id, createdAt: it.createdAt || serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true });
      }
      await batch.commit();
    }
  };
  const addTags = async (list, ids) => {
    let n = 0;
    for (const it of list) {
      const add = ids.filter(id => !(it.studentIds || []).includes(id));
      if (!add.length) continue;
      await writeMirrors(it, add);
      await updateDoc(doc(db, `${libPath(appId)}/${it.id}`), { studentIds: arrayUnion(...add), suggestedIds: arrayRemove(...add), updatedAt: serverTimestamp() });
      n++;
    }
    return n;
  };
  const tagSelected = async (ids) => {
    setPicking(null);
    const list = items.filter(i => sel.has(i.id));
    setBusy(true);
    try { const n = await addTags(list, ids); say(`Etiquetado: ${n} archivo(s)`); setSel(new Set()); }
    catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    setBusy(false);
  };
  const untagSelected = async (sid) => {
    const list = items.filter(i => sel.has(i.id) && (i.studentIds || []).includes(sid));
    setBusy(true);
    try {
      for (const it of list) {
        await deleteDoc(doc(db, mirrorPath(appId, sid, it.id)));
        await updateDoc(doc(db, `${libPath(appId)}/${it.id}`), { studentIds: arrayRemove(sid), notifiedIds: arrayRemove(sid), updatedAt: serverTimestamp() });
      }
      say(`Le saqué ${list.length} archivo(s) a ${nameOf(sid)}`);
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    setBusy(false);
  };
  const removeTag = async (it, sid) => {
    try {
      await deleteDoc(doc(db, mirrorPath(appId, sid, it.id)));
      await updateDoc(doc(db, `${libPath(appId)}/${it.id}`), { studentIds: arrayRemove(sid), notifiedIds: arrayRemove(sid), updatedAt: serverTimestamp() });
    } catch (e) { console.error(e); say(`No se pudo: ${e.message}`, 'error'); }
  };
  const withSug = items.filter(i => (i.suggestedIds || []).some(id => !(i.studentIds || []).includes(id)));
  const acceptSuggestions = async () => {
    setBusy(true);
    try {
      let n = 0;
      for (const it of withSug) { n += await addTags([it], it.suggestedIds); }
      say(`Listo: ${n} archivo(s) etiquetados por su nombre`);
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    setBusy(false);
  };

  // ---------- avisar ----------
  const pendingNotice = new Map(); // sid -> {v, f}
  for (const it of items) {
    if (it.hidden) continue;
    for (const sid of it.studentIds || []) {
      if ((it.notifiedIds || []).includes(sid)) continue;
      const g = pendingNotice.get(sid) || { v: 0, f: 0 };
      if (isPhoto(it)) g.f++; else g.v++;
      pendingNotice.set(sid, g);
    }
  }
  const sendNotice = async () => {
    if (!pendingNotice.size) return;
    if (!(await appConfirm(`¿Avisarles a ${pendingNotice.size} alumno(s) que tienen material nuevo de "${ev.name}"?`))) return;
    setBusy(true);
    const groups = new Map();
    for (const [sid, g] of pendingNotice) {
      const parts = [g.v ? `${g.v} video${g.v === 1 ? '' : 's'}` : '', g.f ? `${g.f} foto${g.f === 1 ? '' : 's'}` : ''].filter(Boolean);
      const body = `Ya están tus ${parts.join(' y ')} de ${ev.name} 🎤`;
      groups.set(body, [...(groups.get(body) || []), sid]);
    }
    let sent = 0;
    for (const [body, ids] of groups) sent += await notify(appId, ids, body);
    try {
      for (const it of items) {
        const add = (it.studentIds || []).filter(sid => !(it.notifiedIds || []).includes(sid));
        if (add.length && !it.hidden) await updateDoc(doc(db, `${libPath(appId)}/${it.id}`), { notifiedIds: arrayUnion(...add) });
      }
    } catch (e) { console.warn(e); }
    setBusy(false);
    say(`Aviso enviado: ${sent} celular(es) (${pendingNotice.size} alumnos).`);
  };

  // ---------- subir ----------
  const addFiles = (list) => {
    const arr = Array.from(list || []).filter(f => kindOf(f));
    if (!arr.length) { say('No son videos ni fotos.', 'info'); return; }
    const now = Date.now();
    const vids = arr.filter(f => kindOf(f) === 'video');
    // Una foto "X - portada.jpg" junto a "X.mp4" es la portada de ese video.
    const coverFor = new Map(), usedAsCover = new Set();
    for (const v of vids) {
      let best = null, score = 0;
      for (const f of arr) { if (kindOf(f) !== 'photo' || !isCoverName(f.name)) continue; const s = coverScore(f.name, v.name); if (s > score) { best = f; score = s; } }
      if (best) { coverFor.set(v, best); usedAsCover.add(best); }
    }
    const jobs = arr.filter(f => !usedAsCover.has(f)).map((file, i) => ({ key: `${now}_${i}_${file.name}`, file, kind: kindOf(file), cover: coverFor.get(file) || null, status: 'pending', progress: 0, error: '' }));
    setUploads(u => [...u, ...jobs]);
  };
  const setUp = (key, patch) => setUploads(u => u.map(j => (j.key === key ? { ...j, ...patch } : j)));
  React.useEffect(() => {
    if (runningRef.current) return;
    const job = uploads.find(j => j.status === 'pending');
    if (!job) return;
    runningRef.current = true;
    (async () => {
      const vid = doc(fsCollection(db, libPath(appId))).id;
      const folder = `artifacts/${appId}/videosAlumnos/${vid}`;
      try {
        setUp(job.key, { status: 'uploading', progress: 0 });
        const fPath = `${folder}/${Date.now()}_${safeName(job.file.name)}`;
        const url = await uploadFile(fPath, job.file, (p) => setUp(job.key, { progress: p * 0.95 }));
        const file = { url, path: fPath, name: job.file.name, size: job.file.size, type: job.file.type || guessType(job.file.name) };
        let data;
        if (job.kind === 'photo') {
          data = { kind: 'photo', title: '', description: '', photo: file, poster: null };
        } else {
          let poster = null;
          const coverFile = job.cover || await (async () => { const b = await grabFrame(job.file); return b ? new File([b], 'portada.jpg', { type: 'image/jpeg' }) : null; })();
          if (coverFile) {
            try { const pPath = `${folder}/portada_${Date.now()}_${safeName(coverFile.name)}`; poster = { url: await uploadFile(pPath, coverFile, () => {}), path: pPath }; }
            catch (e) { console.warn('Portada no subida', e); }
          }
          data = { kind: 'video', title: '', description: '', video: file, poster };
        }
        await setDoc(doc(db, `${libPath(appId)}/${vid}`), {
          ...data, ...evData, hidden: false, studentIds: [], notifiedIds: [],
          suggestedIds: suggestFor(job.file.name, allPeople), createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
        setUp(job.key, { status: 'done', progress: 1 });
      } catch (e) {
        console.error('Subida falló:', e);
        setUp(job.key, { status: 'error', error: e?.code || e?.message || 'Error' });
      } finally {
        runningRef.current = false;
        setUploads(u => [...u]);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploads]);
  const upActive = uploads.filter(j => j.status !== 'done');
  const upDone = uploads.filter(j => j.status === 'done').length;
  const uploading = uploads.some(j => j.status === 'pending' || j.status === 'uploading');

  // ---------- evento ----------
  const saveEvent = async () => {
    const name = (edit.name || '').trim() || ev.name;
    const patch = { name, date: edit.date || ev.date, description: (edit.description || '').trim() };
    setBusy(true);
    try {
      await updateDoc(doc(db, `${evPath(appId)}/${ev.id}`), { ...patch, updatedAt: serverTimestamp() });
      const ip = { event: patch.name, date: patch.date, eventDescription: patch.description };
      for (const it of items) {
        await updateDoc(doc(db, `${libPath(appId)}/${it.id}`), { ...ip, updatedAt: serverTimestamp() });
        for (const sid of it.studentIds || []) await setDoc(doc(db, mirrorPath(appId, sid, it.id)), { ...ip, updatedAt: serverTimestamp() }, { merge: true });
      }
      setEdit(null); say('Evento guardado');
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    setBusy(false);
  };
  const deleteItems = async (list) => {
    for (const it of list) {
      try {
        const ids = it.studentIds || [];
        for (let i = 0; i < ids.length; i += 400) {
          const b = writeBatch(db); ids.slice(i, i + 400).forEach(sid => b.delete(doc(db, mirrorPath(appId, sid, it.id)))); await b.commit();
        }
        await deleteDoc(doc(db, `${libPath(appId)}/${it.id}`));
        for (const p of [mediaOf(it)?.path, it.poster?.path]) { if (p) { try { await deleteObject(stRef(storage, p)); } catch {} } }
      } catch (e) { console.error(e); }
    }
  };
  const deleteEvent = async () => {
    if (!(await appConfirm(`¿Borrar el evento "${ev.name}" con sus ${items.length} archivo(s)? Los alumnos dejan de verlos. No se puede deshacer.`))) return;
    setBusy(true);
    await deleteItems(items);
    try { await deleteDoc(doc(db, `${evPath(appId)}/${ev.id}`)); } catch (e) { console.error(e); }
    setBusy(false); onBack(); say('Evento borrado');
  };
  const deleteSelected = async () => {
    const list = items.filter(i => sel.has(i.id));
    if (!(await appConfirm(`¿Borrar ${list.length} archivo(s)? Los alumnos dejan de verlos. No se puede deshacer.`))) return;
    setBusy(true); await deleteItems(list); setSel(new Set()); setOpen(null); setBusy(false); say('Borrado');
  };

  // ---------- un archivo ----------
  const openItem = (it) => {
    if (open === it.id) { setOpen(null); return; }
    setOpen(it.id);
    setViews({});
    (it.studentIds || []).forEach(async (sid) => {
      try { const s = await getDoc(doc(db, mirrorPath(appId, sid, it.id))); setViews(p => ({ ...p, [sid]: s.exists() ? s.data() : null })); } catch {}
    });
  };
  const patchItem = async (it, patch, msg) => {
    try {
      await updateDoc(doc(db, `${libPath(appId)}/${it.id}`), { ...patch, updatedAt: serverTimestamp() });
      for (const sid of it.studentIds || []) await setDoc(doc(db, mirrorPath(appId, sid, it.id)), { ...pickContent(patch), updatedAt: serverTimestamp() }, { merge: true });
      msg && say(msg);
    } catch (e) { console.error(e); say(`No se pudo: ${e.message}`, 'error'); }
  };
  const changeCover = async (it, file) => {
    if (!file) return;
    try {
      const pPath = `artifacts/${appId}/videosAlumnos/${it.id}/portada_${Date.now()}_${safeName(file.name)}`;
      const url = await uploadFile(pPath, file, () => {});
      const prev = it.poster?.path;
      await patchItem(it, { poster: { url, path: pPath } }, 'Portada cambiada');
      if (prev) { try { await deleteObject(stRef(storage, prev)); } catch {} }
    } catch (e) { console.error(e); say(`No se pudo: ${e.message}`, 'error'); }
  };

  // ---------- filtros ----------
  const taggedPeople = [...new Set(items.flatMap(i => i.studentIds || []))].sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'es'));
  const untagged = items.filter(i => !(i.studentIds || []).length);
  const shown = items.filter(i => filter === 'todos' ? true
    : filter === 'sin' ? !(i.studentIds || []).length
    : filter === 'videos' ? !isPhoto(i)
    : filter === 'fotos' ? isPhoto(i)
    : (i.studentIds || []).includes(filter));
  const allSel = shown.length > 0 && shown.every(i => sel.has(i.id));
  const toggle = (id) => setSel(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const selTagged = [...new Set(items.filter(i => sel.has(i.id)).flatMap(i => i.studentIds || []))];
  const openIt = items.find(i => i.id === open);
  const chip = (k, label) => (
    <button key={k} onClick={() => setFilter(k)} className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${filter === k ? 'bg-[#993556] text-white border-[#993556]' : 'bg-white text-gray-700 border-gray-200'}`}>{label}</button>
  );

  return (<>
    <div className="pt-1">
      <button onClick={onBack} className="text-xs font-semibold text-[#993556]">‹ Todos los eventos</button>
    </div>
    {edit ? (
      <div className="mt-2 rounded-2xl border border-gray-100 bg-gray-50 p-3 space-y-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="text-xs text-gray-600">Nombre<input value={edit.name} onChange={e => setEdit(x => ({ ...x, name: e.target.value }))} className={inputCls} /></label>
          <label className="text-xs text-gray-600">Fecha<input type="date" value={edit.date} onChange={e => setEdit(x => ({ ...x, date: e.target.value }))} className={inputCls} /></label>
        </div>
        <label className="block text-xs text-gray-600">Descripción<textarea rows={2} value={edit.description} onChange={e => setEdit(x => ({ ...x, description: e.target.value }))} className={inputCls} /></label>
        <div className="flex flex-wrap justify-between gap-2">
          <button onClick={deleteEvent} disabled={busy} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-red-600 bg-red-50">Borrar evento</button>
          <span className="flex gap-2">
            <button onClick={() => setEdit(null)} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-600">Cancelar</button>
            <button onClick={saveEvent} disabled={busy} className="px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-[#993556]">Guardar</button>
          </span>
        </div>
      </div>
    ) : (
      <div className="mt-2 flex items-start gap-3 pb-3 border-b border-gray-100">
        <div className="flex-1 min-w-0">
          <p className="text-lg font-bold text-gray-900 leading-tight">{ev.name}</p>
          <p className="text-xs text-gray-500">{fmtDate(ev.date)} · {items.filter(i => !isPhoto(i)).length} video(s) · {items.filter(isPhoto).length} foto(s) · {taggedPeople.length} alumno(s) etiquetados</p>
          {ev.description && <p className="text-xs text-gray-600 mt-1 whitespace-pre-line">{ev.description}</p>}
        </div>
        <button onClick={() => setEdit({ name: ev.name, date: ev.date, description: ev.description || '' })} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-700 bg-gray-100">Editar</button>
      </div>
    )}

    <div className="py-3 space-y-3">
      {/* Paso 1: subir */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer?.files); }}
        onClick={() => fileRef.current?.click()}
        className={`cursor-pointer rounded-2xl border-2 border-dashed p-4 text-center transition ${dragOver ? 'border-[#993556] bg-rose-50' : 'border-gray-300 hover:border-[#993556]/60 bg-white'}`}>
        <p className="text-sm font-semibold text-gray-800">⬆️ Arrastrá acá todos los videos y fotos del evento</p>
        <p className="text-[11px] text-gray-500 mt-0.5">Se suben sin que tengas que elegir nada. Después etiquetás a cada alumno. Una foto "Nombre - portada.jpg" queda de portada del video "Nombre.mp4".</p>
        <input ref={fileRef} type="file" multiple accept="video/*,image/*" className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
      </div>
      {uploads.length > 0 && (
        <div className="rounded-2xl border border-gray-100 bg-white overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b border-gray-100">
            <p className="text-[11px] font-bold uppercase tracking-widest text-gray-400">Subiendo {upDone}/{uploads.length}</p>
            {!uploading && <button onClick={() => setUploads([])} className="text-[11px] font-semibold text-gray-500">Ocultar</button>}
          </div>
          {uploading && <p className="px-3 py-1.5 text-[11px] text-amber-700 bg-amber-50">No cierres esta ventana hasta que termine. Mientras tanto ya podés ir etiquetando lo que va subiendo.</p>}
          <div className="max-h-40 overflow-y-auto divide-y divide-gray-50">
            {upActive.map(j => (
              <div key={j.key} className="px-3 py-1.5 flex items-center gap-2 text-xs">
                <span>{j.kind === 'photo' ? '🖼️' : '🎬'}</span>
                <span className="flex-1 truncate text-gray-700">{j.file.name} <span className="text-gray-400">· {fmtSize(j.file.size)}{j.cover ? ' · con portada' : ''}</span></span>
                {j.status === 'uploading' && <span className="w-24 inline-flex items-center gap-1"><span className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden"><span className="block h-full bg-[#993556]" style={{ width: `${Math.round(j.progress * 100)}%` }} /></span><span className="tabular-nums text-gray-500">{Math.round(j.progress * 100)}%</span></span>}
                {j.status === 'pending' && <span className="text-gray-400">En espera</span>}
                {j.status === 'error' && <button onClick={() => setUp(j.key, { status: 'pending', error: '' })} className="text-red-600 font-semibold underline" title={j.error}>Reintentar</button>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Paso 2: etiquetar */}
      {items.length > 0 && (<>
        {withSug.length > 0 && (
          <div className="rounded-2xl bg-amber-50 border border-amber-200 px-3 py-2.5 flex flex-wrap items-center gap-2 text-xs text-amber-900">
            <span className="flex-1">💡 {withSug.length} archivo(s) se llaman como un alumno. ¿Los etiqueto así?</span>
            <button onClick={acceptSuggestions} disabled={busy} className="px-3 py-1.5 rounded-lg font-bold bg-white border border-amber-300">Sí, etiquetar por nombre</button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          {chip('todos', `Todos (${items.length})`)}
          {chip('sin', `Sin etiquetar (${untagged.length})`)}
          {chip('videos', `Videos (${items.filter(i => !isPhoto(i)).length})`)}
          {chip('fotos', `Fotos (${items.filter(isPhoto).length})`)}
          {taggedPeople.map(sid => chip(sid, `${nameOf(sid)} (${items.filter(i => (i.studentIds || []).includes(sid)).length})`))}
        </div>
        <div className="sticky top-0 z-10 rounded-2xl bg-white border border-gray-200 shadow-sm px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5 font-semibold text-gray-700">
            <input type="checkbox" checked={allSel} onChange={() => setSel(s => { const n = new Set(s); shown.forEach(i => allSel ? n.delete(i.id) : n.add(i.id)); return n; })} className="accent-[#993556]" />
            {sel.size ? `${sel.size} seleccionado(s)` : 'Seleccionar todos'}
          </label>
          <span className="flex-1" />
          <button onClick={() => setPicking(picking === 'tag' ? null : 'tag')} disabled={!sel.size || busy} className="px-3 py-1.5 rounded-lg font-bold text-white bg-[#993556] disabled:opacity-40">🏷 Etiquetar alumnos</button>
          {selTagged.length > 0 && (
            <select value="" onChange={e => e.target.value && untagSelected(e.target.value)} disabled={busy} className="px-2 py-1.5 rounded-lg border border-gray-200 bg-white text-xs">
              <option value="">Quitar etiqueta…</option>
              {selTagged.map(sid => <option key={sid} value={sid}>{nameOf(sid)}</option>)}
            </select>
          )}
          {sel.size > 0 && <button onClick={deleteSelected} disabled={busy} className="px-3 py-1.5 rounded-lg font-semibold text-red-600 bg-red-50">Borrar</button>}
          {picking === 'tag' && (
            <div className="w-full">
              <PeoplePicker people={people} title={`¿Quiénes están en estos ${sel.size} archivo(s)?`} onCancel={() => setPicking(null)} onDone={tagSelected} />
              <label className="mt-1 flex items-center gap-1.5 text-[11px] text-gray-500">
                <input type="checkbox" checked={withArchived} onChange={e => setWithArchived(e.target.checked)} className="accent-[#993556]" />
                Mostrar también alumnos archivados
              </label>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {shown.map(it => <Tile key={it.id} it={it} selected={sel.has(it.id)} active={open === it.id} onToggle={() => toggle(it.id)} onOpen={() => openItem(it)} nameOf={nameOf} />)}
        </div>
        {shown.length === 0 && <p className="text-xs text-gray-400 text-center py-3">Nada con este filtro.</p>}

        {openIt && (
          <div className="rounded-2xl border border-[#993556]/30 bg-white p-3 space-y-3">
            <div className="flex items-start gap-3 flex-wrap">
              {isPhoto(openIt)
                ? <a href={openIt.photo?.url} target="_blank" rel="noreferrer"><img src={openIt.photo?.url} alt="" className="max-h-56 rounded-xl bg-gray-50" /></a>
                : <video src={openIt.video?.url} poster={openIt.poster?.url} controls playsInline preload="metadata" className="w-full max-w-sm rounded-xl bg-black" />}
              <div className="flex-1 min-w-[200px] space-y-2">
                <ItemFields key={openIt.id} it={openIt} onSave={(p) => patchItem(openIt, p, 'Guardado')} />
                <div className="flex flex-wrap gap-2">
                  {!isPhoto(openIt) && <button onClick={() => coverRef.current?.click()} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-700 bg-gray-100">Cambiar portada</button>}
                  <input ref={coverRef} type="file" accept="image/*" className="hidden" onChange={e => { changeCover(openIt, e.target.files?.[0]); e.target.value = ''; }} />
                  <button onClick={() => patchItem(openIt, { hidden: !openIt.hidden }, openIt.hidden ? 'Visible otra vez' : 'Oculto: los alumnos no lo ven')} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-700 bg-gray-100">{openIt.hidden ? 'Mostrar' : 'Ocultar'}</button>
                  <button onClick={async () => { if (await appConfirm('¿Borrar este archivo? No se puede deshacer.')) { await deleteItems([openIt]); setOpen(null); say('Borrado'); } }} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-red-600 bg-red-50">Borrar</button>
                  <button onClick={() => setOpen(null)} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-500">Cerrar</button>
                </div>
              </div>
            </div>
            <div>
              <p className="text-[11px] font-semibold text-gray-500 mb-1">Etiquetados ({(openIt.studentIds || []).length}) · lo ven en su portal</p>
              <div className="flex flex-wrap gap-1.5">
                {(openIt.studentIds || []).map(sid => (
                  <span key={sid} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-rose-50 text-xs text-[#72243E]">
                    {nameOf(sid)}
                    <span className={`text-[10px] ${views[sid]?.viewedAt ? 'text-emerald-600' : 'text-gray-400'}`}>{views[sid]?.viewedAt ? `👁${views[sid]?.downloadedAt ? ' ⬇' : ''}` : ''}</span>
                    <button onClick={() => removeTag(openIt, sid)} className="w-4 h-4 rounded-full text-gray-400 hover:text-red-600" aria-label="Quitar">✕</button>
                  </span>
                ))}
                {(openIt.suggestedIds || []).filter(id => !(openIt.studentIds || []).includes(id)).map(sid => (
                  <button key={sid} onClick={() => addTags([openIt], [sid])} className="px-2 py-0.5 rounded-full text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-300">+ {nameOf(sid)}?</button>
                ))}
                <button onClick={() => setPicking(picking === 'one' ? null : 'one')} className="px-2 py-0.5 rounded-full text-xs font-semibold text-[#993556] border border-[#993556]/30">+ Etiquetar</button>
              </div>
              {picking === 'one' && (
                <PeoplePicker people={people.filter(p => !(openIt.studentIds || []).includes(p.id))} title="¿Quiénes están en este archivo?"
                  onCancel={() => setPicking(null)} onDone={async (ids) => { setPicking(null); await addTags([openIt], ids); }} />
              )}
            </div>
          </div>
        )}

        {/* Paso 3: avisar */}
        <div className="rounded-2xl bg-gray-50 border border-gray-100 px-3 py-2.5 flex flex-wrap items-center gap-2 text-xs">
          <span className="flex-1 text-gray-600">
            {untagged.length ? `${untagged.length} archivo(s) sin etiquetar: nadie los ve todavía. ` : ''}
            {pendingNotice.size ? `${pendingNotice.size} alumno(s) con material nuevo sin avisar.` : 'Todos los etiquetados ya fueron avisados.'}
          </span>
          <button onClick={sendNotice} disabled={!pendingNotice.size || busy} className="px-3 py-1.5 rounded-lg font-bold text-white bg-[#993556] disabled:opacity-40">🔔 Avisar a los alumnos</button>
        </div>
      </>)}
    </div>
  </>);
};

const ItemFields = ({ it, onSave }) => {
  const [t, setT] = React.useState(it.title || '');
  const [d, setD] = React.useState(it.description || '');
  const dirty = t !== (it.title || '') || d !== (it.description || '');
  return (
    <div className="space-y-1.5">
      <input value={t} onChange={e => setT(e.target.value)} placeholder={isPhoto(it) ? 'Título (opcional)' : 'Título del video'} className={inputCls} />
      <textarea rows={2} value={d} onChange={e => setD(e.target.value)} placeholder="Descripción (opcional)" className={inputCls} />
      {dirty && <button onClick={() => onSave({ title: t.trim(), description: d.trim() })} className="px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-[#993556]">Guardar</button>}
      <p className="text-[10px] text-gray-400 truncate">{mediaOf(it)?.name} · {fmtSize(mediaOf(it)?.size)}</p>
    </div>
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
        <p className="text-lg font-semibold text-gray-900 leading-tight">{v.title || 'Tu video'}</p>
        {v.date && <p className="text-xs text-gray-500">{fmtDate(v.date)}</p>}
      </div>
      <video src={v.video.url} poster={v.poster?.url} controls playsInline preload="metadata" className="w-full max-h-[55dvh] rounded-2xl bg-black" />
      {v.description && <p className="text-sm text-gray-700 whitespace-pre-line">{v.description}</p>}
      <MediaActions entry={v.video} title={v.title || v.event || 'Video'} onDownloaded={onDownloaded} />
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
    const id = v.eventId || v.event || 'otros';
    let g = groups.find(x => x.id === id);
    if (!g) { g = { id, k: v.event || 'Otros', date: v.date, desc: v.eventDescription || '', vids: [], photos: [] }; groups.push(g); }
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
  const pg = photoAt && groups.find(g => g.id === photoAt.k);
  return (<>
    {groups.map(g => (
      <div key={g.id} className="space-y-2">
        <div className="px-1">
          <p className="text-[11px] font-bold uppercase tracking-widest text-[#993556]">{g.k}</p>
          {g.date && <p className="text-[11px] text-gray-400">{fmtDate(g.date)}</p>}
          {g.desc && <p className="text-xs text-gray-600 mt-1 whitespace-pre-line">{g.desc}</p>}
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
              <p className="text-sm font-semibold text-gray-900">{v.title || 'Tu video'}</p>
              {v.description && <p className="text-xs text-gray-600 mt-1 line-clamp-2">{v.description}</p>}
            </div>
          </button>
        ))}
        {g.photos.length > 0 && (
          <div className="rounded-3xl bg-white border border-gray-100 p-2.5">
            <p className="text-xs font-semibold text-gray-600 mb-1.5 px-1">Fotos ({g.photos.length}) · tocá una para verla en grande</p>
            <div className="grid grid-cols-3 gap-1.5">
              {g.photos.map((p, i) => (
                <button key={p.id} onClick={() => setPhotoAt({ k: g.id, i })} className="relative aspect-square rounded-xl overflow-hidden bg-gray-100">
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
    {pg && <PhotoViewer list={pg.photos} index={Math.min(photoAt.i, pg.photos.length - 1)} onIndex={(i) => setPhotoAt({ k: pg.id, i })}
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
        <span className="block text-xs text-gray-500 mt-0.5 line-clamp-2">{one ? [one.title || 'Tu video', one.event].filter(Boolean).join(' · ') : (events.join(' · ') || 'Están en la pestaña Videos')}</span>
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
        <div key={g.id} className="py-1">
          <p className="text-xs font-semibold text-gray-800">{g.k} <span className="font-normal text-gray-400">{fmtDate(g.date)}</span></p>
          {g.vids.map(r => (
            <div key={r.id} className="flex flex-wrap items-center gap-2 text-xs pl-2">
              <span className="text-gray-700">🎬 {r.title || 'Video'}</span>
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
