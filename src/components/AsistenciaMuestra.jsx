// Asistencia de una muestra: quién entró con su entrada (QR escaneado),
// agrupado por el alumno que la vendió. Solo lectura.
import React from 'react';
import { collection as fsCollection, getDocs, query, where } from 'firebase/firestore';
import { Modal, ModalHeader } from './Modal.jsx';

const toDate = (v) => (v?.toDate ? v.toDate() : v?.seconds ? new Date(v.seconds * 1000) : v ? new Date(v) : null);
const hhmm = (d) => d ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '';
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const fmtDate = (ymd) => { const [y, m, d] = String(ymd || '').split('-'); return d ? `${d}/${m}/${y}` : ''; };

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const download = (name, text) => {
  const blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
};

export const AsistenciaMuestraModal = ({ isOpen, onClose, db, appId, event }) => {
  const [tickets, setTickets] = React.useState(null);
  const [error, setError] = React.useState('');
  const [open, setOpen] = React.useState(null);
  const [sort, setSort] = React.useState('entraron');

  React.useEffect(() => {
    if (!isOpen || !db || !appId || !event?.id) return;
    let alive = true;
    (async () => {
      try {
        const s = await getDocs(query(fsCollection(db, `artifacts/${appId}/events/${event.id}/tickets`), where('status', 'in', ['active', 'used'])));
        if (alive) setTickets(s.docs.map(d => ({ id: d.id, ...d.data() })));
      } catch (e) { console.error(e); if (alive) setError(e.message); }
    })();
    return () => { alive = false; };
  }, [isOpen, db, appId, event?.id]);

  const data = React.useMemo(() => {
    if (!tickets) return null;
    const participants = Array.isArray(event?.participants) ? event.participants : [];
    const nameById = new Map(participants.map(p => [p.id || p.studentId, p.name || p.studentName]));
    const by = new Map();
    for (const t of tickets) {
      const sid = t.assignedTo || 'sin-alumno';
      if (!by.has(sid)) by.set(sid, { sid, name: nameById.get(sid) || t.assignedToName || 'Sin alumno', sold: 0, used: 0, guests: [], missing: [] });
      const r = by.get(sid);
      r.sold++;
      const g = { n: t.ticketNumber, guest: (t.guestName || '').trim(), at: toDate(t.usedAt) };
      if (t.status === 'used') { r.used++; r.guests.push(g); } else r.missing.push(g);
    }
    const rows = [...by.values()].map(r => ({ ...r, rate: pct(r.used, r.sold), guests: r.guests.sort((a, b) => (a.at?.getTime() || 0) - (b.at?.getTime() || 0)) }));
    const sold = tickets.length, used = tickets.filter(t => t.status === 'used').length;
    const named = tickets.filter(t => (t.guestName || '').trim()).length;
    // ingresos cada 15 minutos
    // Solo los escaneos del día de la muestra (los de otros días son pruebas).
    const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const allTimes = tickets.filter(t => t.status === 'used').map(t => toDate(t.usedAt)).filter(Boolean);
    const times = allTimes.filter(d => !event?.date || ymd(d) === event.date).sort((a, b) => a - b);
    const otherDay = allTimes.length - times.length;
    const buckets = [];
    if (times.length) {
      const start = new Date(times[0]); start.setMinutes(Math.floor(start.getMinutes() / 15) * 15, 0, 0);
      const end = times[times.length - 1];
      for (let t = new Date(start); t <= end; t = new Date(t.getTime() + 15 * 60000)) buckets.push({ from: new Date(t), n: 0 });
      for (const x of times) { const i = Math.floor((x - start) / (15 * 60000)); if (buckets[i]) buckets[i].n++; }
    }
    const peak = buckets.reduce((m, b) => (b.n > (m?.n || 0) ? b : m), null);
    return { rows, sold, used, named, buckets, peak, otherDay, first: times[0], last: times[times.length - 1], students: rows.filter(r => r.sid !== 'sin-alumno').length };
  }, [tickets, event]);

  const sorted = React.useMemo(() => {
    if (!data) return [];
    const r = [...data.rows];
    if (sort === 'entraron') r.sort((a, b) => b.used - a.used || b.sold - a.sold || a.name.localeCompare(b.name, 'es'));
    if (sort === 'porcentaje') r.sort((a, b) => b.rate - a.rate || b.used - a.used);
    if (sort === 'nombre') r.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return r;
  }, [data, sort]);

  const [pdfBusy, setPdfBusy] = React.useState(false);
  const exportPdf = async () => {
    if (!tickets) return;
    setPdfBusy(true);
    try {
      const [{ default: jsPDF }, { buildAsistenciaPdf }] = await Promise.all([import('jspdf'), import('../utils/asistenciaPdf.js')]);
      const docPdf = buildAsistenciaPdf(jsPDF, { event, tickets });
      docPdf.save(`asistencia-${(event?.title || 'muestra').replace(/[^\w]+/g, '-').slice(0, 40)}-${event?.date || ''}.pdf`);
    } catch (e) { console.error(e); alert('No se pudo generar el PDF.'); }
    finally { setPdfBusy(false); }
  };
  const exportCsv = () => {
    if (!data) return;
    const lines = [['Alumno', 'Entrada N°', 'Invitado', 'Estado', 'Hora de ingreso'].map(csvCell).join(';')];
    for (const r of sorted) {
      for (const g of r.guests) lines.push([r.name, g.n, g.guest, 'Asistió', hhmm(g.at)].map(csvCell).join(';'));
      for (const g of r.missing) lines.push([r.name, g.n, g.guest, 'No vino', ''].map(csvCell).join(';'));
    }
    lines.push('');
    lines.push(['Alumno', 'Vendidas', 'Entraron', '% asistencia'].map(csvCell).join(';'));
    for (const r of sorted) lines.push([r.name, r.sold, r.used, `${r.rate}%`].map(csvCell).join(';'));
    download(`asistencia-${(event?.title || 'muestra').replace(/[^\w]+/g, '-').slice(0, 40)}-${event?.date || ''}.csv`, lines.join('\n'));
  };

  if (!isOpen) return null;
  const maxSold = data ? Math.max(1, ...data.rows.map(r => r.sold)) : 1;
  const maxB = data ? Math.max(1, ...data.buckets.map(b => b.n)) : 1;

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" footer={<></>}>
      <ModalHeader icon="📊" title="Asistencia" subtitle={`${event?.title || 'Muestra'} • ${fmtDate(event?.date)}`} />
      <div className="py-3 space-y-5">
        {error && <p className="text-sm text-red-600">No se pudieron leer las entradas: {error}</p>}
        {!data && !error && <p className="text-sm text-gray-400 text-center py-8">Cargando entradas…</p>}
        {data && (<>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[
              ['Entradas vendidas', data.sold, 'text-gray-900'],
              ['Entraron', data.used, 'text-emerald-700'],
              ['Asistencia', `${pct(data.used, data.sold)}%`, 'text-[#993556]'],
              ['No vinieron', data.sold - data.used, 'text-gray-500'],
            ].map(([l, v, c]) => (
              <div key={l} className="rounded-2xl bg-gray-50 px-3 py-3 text-center"><p className={`text-2xl font-bold tabular-nums ${c}`}>{v}</p><p className="text-[11px] text-gray-500">{l}</p></div>
            ))}
          </div>
          <p className="text-xs text-gray-500">
            {data.students} alumnos vendieron entradas
            {data.first ? ` · primer ingreso ${hhmm(data.first)}, último ${hhmm(data.last)}` : ''}
            {data.peak ? ` · más gente entre ${hhmm(data.peak.from)} y ${hhmm(new Date(data.peak.from.getTime() + 15 * 60000))} (${data.peak.n})` : ''}
            {` · ${data.named} entradas tenían nombre de invitado`}
            {data.otherDay ? ` · ${data.otherDay} escaneadas otro día (pruebas, no van en el gráfico)` : ''}
          </p>

          {data.buckets.length > 0 && (
            <div className="rounded-2xl border border-gray-100 bg-white p-4">
              <p className="text-sm font-semibold text-gray-900 mb-3">Ingresos cada 15 minutos</p>
              <div className="flex items-end gap-1 h-32">
                {data.buckets.map(b => (
                  <div key={b.from.getTime()} className="flex-1 min-w-0 flex flex-col items-center justify-end h-full">
                    <span className="text-[10px] text-gray-600 tabular-nums">{b.n || ''}</span>
                    <div className="w-full rounded-t bg-[#993556]" style={{ height: `${(b.n / maxB) * 100}%`, minHeight: b.n ? 3 : 0 }} />
                  </div>
                ))}
              </div>
              <div className="flex gap-1 mt-1">
                {data.buckets.map((b, i) => <span key={i} className="flex-1 min-w-0 text-center text-[9px] text-gray-400 truncate">{i % 2 === 0 ? hhmm(b.from) : ''}</span>)}
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-gray-100 bg-white">
            <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-gray-50">
              <p className="text-sm font-semibold text-gray-900 flex-1">Por alumno</p>
              <span className="flex items-center gap-3 text-[11px] text-gray-500"><span className="flex items-center gap-1"><span className="w-3 h-2 rounded-sm bg-[#993556]" />Entraron</span><span className="flex items-center gap-1"><span className="w-3 h-2 rounded-sm bg-rose-100" />No vinieron</span></span>
              <select value={sort} onChange={(e) => setSort(e.target.value)} className="px-2 py-1 rounded-lg border border-gray-200 text-xs">
                <option value="entraron">Más invitados</option><option value="porcentaje">Mayor %</option><option value="nombre">Nombre</option>
              </select>
              <button onClick={exportCsv} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-emerald-700 bg-emerald-50">⬇ Excel</button>
              <button onClick={exportPdf} disabled={pdfBusy} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-[#993556] disabled:opacity-50">{pdfBusy ? 'Generando…' : '⬇ PDF completo'}</button>
            </div>
            <div className="divide-y divide-gray-50">
              {sorted.map(r => (
                <div key={r.sid}>
                  <button onClick={() => setOpen(open === r.sid ? null : r.sid)} className="w-full text-left px-4 py-2.5 hover:bg-gray-50">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="flex-1 min-w-0 truncate font-medium text-gray-900">{r.name}</span>
                      <span className="tabular-nums text-gray-700"><b>{r.used}</b>/{r.sold}</span>
                      <span className={`w-12 text-right tabular-nums text-xs font-semibold ${r.rate >= 80 ? 'text-emerald-700' : r.rate >= 50 ? 'text-amber-700' : 'text-red-600'}`}>{r.rate}%</span>
                      <span className="text-gray-300 text-xs">{open === r.sid ? '▴' : '▾'}</span>
                    </div>
                    <div className="mt-1.5 h-2 rounded-full bg-gray-50 overflow-hidden" style={{ width: `${(r.sold / maxSold) * 100}%` }}>
                      <div className="h-full flex"><div className="bg-[#993556]" style={{ width: `${pct(r.used, r.sold)}%` }} /><div className="bg-rose-100 flex-1" /></div>
                    </div>
                  </button>
                  {open === r.sid && (
                    <div className="px-4 pb-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-0.5 text-xs">
                      {r.guests.map(g => <p key={`u${g.n}`} className="text-gray-800">✓ <span className="text-gray-400">N° {g.n}</span> {g.guest || <i className="text-gray-400">sin nombre</i>} <span className="text-gray-400">· {hhmm(g.at)}</span></p>)}
                      {r.missing.map(g => <p key={`m${g.n}`} className="text-gray-400">✕ N° {g.n} {g.guest || 'sin nombre'} · no vino</p>)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </>)}
      </div>
    </Modal>
  );
};
