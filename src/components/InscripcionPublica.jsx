// Formulario público de inscripción al ciclo siguiente (#/anotarme).
// No escribe en Firestore: lo manda a la función submitPublicSignup, que
// valida todo y lo guarda donde solo el staff lo puede leer.
import React from 'react';
import { collection as fsCollection, onSnapshot, query, where } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { DEFAULT_ENROLLMENT_NOTE } from './Inscripcion.jsx';
import { isHolidayLogoOn } from '../utils/businessRules.js';

const DAYS = [['lun', 'Lunes'], ['mar', 'Martes'], ['mie', 'Miércoles'], ['jue', 'Jueves']];
const SLOTS = [['12-14', '12 a 14 hs'], ['14-16', '14 a 16 hs'], ['16-19', '16 a 19 hs']];
const TYPES = [['individual', 'Individual'], ['group', 'Grupal'], ['choir', 'Coral'], ['harmony', 'Armonía'], ['unsure', 'Todavía no sé']];
const EXP = [['none', 'Nunca canté'], ['some', 'Un poco, por mi cuenta'], ['yes', 'Sí, con profe']];
const SOURCES = [['instagram', 'Instagram'], ['recomendacion', 'Me lo recomendaron'], ['google', 'Google'], ['muestra', 'Fui a una muestra'], ['otro', 'Otro']];
const fmtMoney = (n) => new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(Number(n) || 0);
const toDate = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);
const WD = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const fmtWhen = (v) => { const d = toDate(v); if (!d) return ''; return `${WD[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1} a las ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

const Chip = ({ on, children, onClick }) => (
  <button type="button" onClick={onClick}
    className={`px-3.5 py-2 rounded-full text-sm font-medium border transition ${on ? 'bg-[#993556] border-[#993556] text-white' : 'bg-white border-gray-300 text-gray-800'}`}>{children}</button>
);
const Field = ({ label, children, hint }) => (
  <label className="block">
    <span className="block text-sm font-semibold text-gray-800 mb-1.5">{label}</span>
    {children}
    {hint ? <span className="block text-xs text-gray-500 mt-1">{hint}</span> : null}
  </label>
);
const inputCls = 'w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-base text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#993556]/30 focus:border-[#993556]';

export const InscripcionPublica = ({ db, appId }) => {
  const [cfg, setCfg] = React.useState(undefined);
  const [f, setF] = React.useState({ firstName: '', lastName: '', whatsapp: '', email: '', age: '', guardianName: '', guardianWhatsapp: '', classType: '', experience: '', days: [], slots: [], source: '', dni: '', comment: '', accepted: false, website: '' });
  const [err, setErr] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [done, setDone] = React.useState(null);
  const [now, setNow] = React.useState(Date.now());
  const testToken = React.useMemo(() => { try { return new URLSearchParams((window.location.hash.split('?')[1] || '')).get('t') || ''; } catch { return ''; } }, []);

  React.useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  React.useEffect(() => {
    if (!db || !appId) return;
    return onSnapshot(query(fsCollection(db, `artifacts/${appId}/enrollments`), where('active', '==', true)),
      (s) => { const d = s.docs.map(x => ({ id: x.id, ...x.data() })).sort((a, b) => String(b.cycle).localeCompare(String(a.cycle)))[0]; setCfg(d || null); },
      () => setCfg(null));
  }, [db, appId]);
  React.useEffect(() => { document.title = 'Inscripciones · Estudio de Canto Sandra Paloschi'; }, []);

  const set = (k) => (e) => setF(p => ({ ...p, [k]: e.target.value }));
  const toggle = (k, v) => setF(p => ({ ...p, [k]: p[k].includes(v) ? p[k].filter(x => x !== v) : [...p[k], v] }));
  const age = parseInt(f.age, 10);
  const minor = Number.isFinite(age) && age < 18;
  const cycle = cfg?.id || '';
  const fee = Number(cfg?.publicFee ?? 80000);
  const note = (cfg?.note ?? DEFAULT_ENROLLMENT_NOTE) || '';
  const contact = cfg?.contactName || 'China';
  const openAt = toDate(cfg?.publicOpenAt)?.getTime() || Infinity;
  const isTest = !!(cfg?.publicTestToken && testToken && testToken === cfg.publicTestToken);
  const open = cfg && !cfg.publicClosed && (now >= openAt || isTest);

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    const wa = f.whatsapp.replace(/\D/g, '');
    if (f.firstName.trim().length < 2 || f.lastName.trim().length < 2) return setErr('Completá tu nombre y apellido.');
    if (wa.length < 8) return setErr('Revisá tu número de WhatsApp (con código de área).');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.trim())) return setErr('Revisá tu email.');
    if (!Number.isFinite(age) || age < 4 || age > 99) return setErr('Revisá la edad.');
    if (minor && (f.guardianName.trim().length < 2 || f.guardianWhatsapp.replace(/\D/g, '').length < 8)) return setErr('Completá los datos del adulto responsable.');
    if (!f.classType) return setErr('Elegí qué tipo de clase te interesa.');
    if (!f.accepted) return setErr('Para enviar, marcá que leíste cómo funciona la matrícula.');
    setSending(true);
    try {
      const fn = httpsCallable(getFunctions(), 'submitPublicSignup');
      const r = await fn({ ...f, cycle, testToken: isTest ? testToken : '' });
      setDone(r.data?.duplicate ? 'dup' : 'ok');
      try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch {}
    } catch (e2) {
      console.error('submitPublicSignup', e2);
      const code = String(e2?.code || '');
      const msg = code.includes('internal') || code.includes('unavailable') || !e2?.message
        ? 'No se pudo enviar. Probá de nuevo en un momento; si sigue fallando, escribinos por WhatsApp.'
        : e2.message;
      setErr(msg);
    } finally { setSending(false); }
  };

  return (
    <div className="min-h-screen bg-[#faf6f4] text-gray-900" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <header className="bg-[#993556] text-white">
        <div className="max-w-xl mx-auto px-5 pt-8 pb-7">
          <div className="w-14 h-14 rounded-full bg-white grid place-items-center mb-4"><img src={isHolidayLogoOn() ? '/logo-navidad.png' : '/logo.png'} alt="" className="w-10 h-10 object-contain" /></div>
          <p className="text-sm opacity-85">Estudio de Canto Sandra Paloschi</p>
          <h1 className="text-3xl font-semibold leading-tight mt-1">Inscripciones {cycle || ''}</h1>
          <p className="text-sm opacity-90 mt-2">Anotate para el próximo ciclo. Después {contact} te escribe por WhatsApp para coordinar tu horario.</p>
        </div>
      </header>

      <main className="max-w-xl mx-auto px-5 py-6">
        {cfg === undefined && <p className="text-center text-gray-500 py-10">Cargando…</p>}
        {cfg === null && <div className="rounded-3xl bg-white border border-gray-100 p-6 text-center"><p className="font-semibold">Por ahora no hay inscripciones abiertas.</p><p className="text-sm text-gray-500 mt-1">Seguinos en Instagram para enterarte cuándo abren.</p></div>}

        {cfg && !open && !done && (
          <div className="rounded-3xl bg-white border border-gray-100 p-6 text-center">
            <p className="text-4xl">🎤</p>
            <p className="text-lg font-semibold mt-2">{cfg.publicClosed ? 'La inscripción está cerrada' : 'Las inscripciones abren pronto'}</p>
            {!cfg.publicClosed && <p className="text-sm text-gray-600 mt-1">Abren el <b>{fmtWhen(cfg.publicOpenAt)}</b>. Guardá este link y volvé ese día.</p>}
          </div>
        )}

        {done && (
          <div className="rounded-3xl bg-white border border-gray-100 p-6 text-center">
            <div className="w-14 h-14 rounded-full bg-emerald-50 text-emerald-600 grid place-items-center mx-auto text-2xl">✓</div>
            <p className="text-lg font-semibold mt-3">{done === 'dup' ? 'Ya estabas anotado/a' : '¡Listo, ya estás anotado/a!'}</p>
            <p className="text-sm text-gray-600 mt-1">{done === 'dup' ? `Tenemos tu inscripción con ese número. ${contact} te va a escribir por WhatsApp.` : `${contact} te va a escribir por WhatsApp para coordinar tu horario. Todavía no tenés que pagar nada.`}</p>
          </div>
        )}

        {cfg && open && !done && (
          <form onSubmit={submit} className="space-y-6" noValidate>
            {isTest && <p className="rounded-2xl bg-amber-100 text-amber-900 text-sm px-4 py-2.5">🧪 Modo prueba: este envío queda marcado como prueba.</p>}

            <section className="rounded-3xl bg-white border border-gray-100 p-5 space-y-4">
              <h2 className="text-lg font-semibold">Tus datos</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Nombre"><input className={inputCls} value={f.firstName} onChange={set('firstName')} autoComplete="given-name" maxLength={60} /></Field>
                <Field label="Apellido"><input className={inputCls} value={f.lastName} onChange={set('lastName')} autoComplete="family-name" maxLength={60} /></Field>
                <Field label="WhatsApp" hint="Con código de área, sin 0 ni 15. Ej.: 221 555 1234"><input className={inputCls} value={f.whatsapp} onChange={set('whatsapp')} inputMode="tel" autoComplete="tel" maxLength={20} /></Field>
                <Field label="Email"><input className={inputCls} value={f.email} onChange={set('email')} inputMode="email" autoComplete="email" maxLength={120} /></Field>
                <Field label="Edad"><input className={inputCls} value={f.age} onChange={(e) => setF(p => ({ ...p, age: e.target.value.replace(/\D/g, '').slice(0, 2) }))} inputMode="numeric" /></Field>
                <Field label="DNI (opcional)" hint="Lo vas a usar para entrar a tu portal de alumno."><input className={inputCls} value={f.dni} onChange={(e) => setF(p => ({ ...p, dni: e.target.value.replace(/\D/g, '').slice(0, 9) }))} inputMode="numeric" /></Field>
              </div>
              {minor && (
                <div className="rounded-2xl bg-rose-50 p-4 space-y-3">
                  <p className="text-sm font-semibold text-[#72243E]">Como sos menor de 18, necesitamos un adulto responsable</p>
                  <Field label="Nombre del adulto"><input className={inputCls} value={f.guardianName} onChange={set('guardianName')} maxLength={80} /></Field>
                  <Field label="WhatsApp del adulto"><input className={inputCls} value={f.guardianWhatsapp} onChange={set('guardianWhatsapp')} inputMode="tel" maxLength={20} /></Field>
                </div>
              )}
            </section>

            <section className="rounded-3xl bg-white border border-gray-100 p-5 space-y-4">
              <h2 className="text-lg font-semibold">Tus clases</h2>
              <div><p className="text-sm font-semibold text-gray-800 mb-2">¿Qué tipo de clase te interesa?</p><div className="flex flex-wrap gap-2">{TYPES.map(([v, l]) => <Chip key={v} on={f.classType === v} onClick={() => setF(p => ({ ...p, classType: v, ...(['group', 'choir', 'harmony'].includes(v) ? { days: [], slots: [] } : {}) }))}>{l}</Chip>)}</div></div>
              <div><p className="text-sm font-semibold text-gray-800 mb-2">¿Cantaste antes?</p><div className="flex flex-wrap gap-2">{EXP.map(([v, l]) => <Chip key={v} on={f.experience === v} onClick={() => setF(p => ({ ...p, experience: v }))}>{l}</Chip>)}</div></div>
              {['group', 'choir', 'harmony'].includes(f.classType) ? (
                <p className="rounded-2xl bg-rose-50 px-3.5 py-2.5 text-sm text-[#72243E]">📅 Los días y horarios de las clases {f.classType === 'group' ? 'grupales' : f.classType === 'choir' ? 'corales' : 'de armonía'} están <b>a confirmar</b>. {contact} te va a avisar por WhatsApp.</p>
              ) : (<>
              <p className="rounded-2xl bg-rose-50 px-3.5 py-2.5 text-sm text-[#72243E]">📅 Las clases individuales son de <b>lunes a jueves, de 12 a 19 hs</b>.</p>
              <div><p className="text-sm font-semibold text-gray-800 mb-2">¿Qué días te quedan mejor?</p><div className="flex flex-wrap gap-2">{DAYS.map(([v, l]) => <Chip key={v} on={f.days.includes(v)} onClick={() => toggle('days', v)}>{l}</Chip>)}</div></div>
              <div><p className="text-sm font-semibold text-gray-800 mb-2">¿En qué horario?</p><div className="flex flex-wrap gap-2">{SLOTS.map(([v, l]) => <Chip key={v} on={f.slots.includes(v)} onClick={() => toggle('slots', v)}>{l}</Chip>)}</div></div>
              </>)}
              <div><p className="text-sm font-semibold text-gray-800 mb-2">¿Cómo nos conociste?</p><div className="flex flex-wrap gap-2">{SOURCES.map(([v, l]) => <Chip key={v} on={f.source === v} onClick={() => setF(p => ({ ...p, source: v }))}>{l}</Chip>)}</div></div>
              <Field label="¿Algo más que quieras contarnos? (opcional)"><textarea className={inputCls} rows={3} value={f.comment} onChange={set('comment')} maxLength={600} placeholder="Estilos que te gustan, objetivos, horarios que no podés…" /></Field>
            </section>

            <section className="rounded-3xl bg-white border border-gray-100 p-5 space-y-3">
              <h2 className="text-lg font-semibold">Cómo sigue</h2>
              <ol className="text-sm text-gray-700 space-y-1.5 list-decimal pl-5">
                <li>{contact} te escribe por WhatsApp para coordinar tu horario.</li>
                <li>Con el horario confirmado, abonás la matrícula {cycle} de <b>${fmtMoney(fee)}</b> para reservar tu lugar.</li>
                <li>Te damos acceso a tu portal de alumno.</li>
              </ol>
              {note && <p className="rounded-2xl bg-gray-50 px-3.5 py-3 text-xs text-gray-600 leading-relaxed"><b className="text-gray-800">Para tener en cuenta:</b> {note}</p>}
              <label className="flex items-start gap-3 text-sm text-gray-800 cursor-pointer">
                <input type="checkbox" checked={f.accepted} onChange={(e) => setF(p => ({ ...p, accepted: e.target.checked }))} className="mt-0.5 w-5 h-5 accent-[#993556] flex-none" />
                <span>Leí cómo funciona la inscripción y la matrícula.</span>
              </label>
            </section>

            {/* Campo trampa para robots: las personas no lo ven */}
            <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, overflow: 'hidden' }}>
              <label>Sitio web<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} /></label>
            </div>

            {err && <p className="rounded-2xl bg-red-50 text-red-700 text-sm px-4 py-3" role="alert">{err}</p>}
            <button type="submit" disabled={sending} className="w-full py-4 rounded-2xl text-base font-semibold text-white bg-[#993556] active:bg-[#72243E] disabled:opacity-60">{sending ? 'Enviando…' : 'Enviar inscripción'}</button>
            <p className="text-xs text-gray-400 text-center">Tus datos solo los ve el estudio y se usan para coordinar tus clases.</p>
          </form>
        )}
      </main>
    </div>
  );
};
