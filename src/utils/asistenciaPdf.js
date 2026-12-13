// PDF de asistencia de una muestra (jsPDF). Se usa desde el admin
// (AsistenciaMuestra.jsx) y también se puede correr en Node con los mismos datos.
//   buildAsistenciaPdf(jsPDF, { event, tickets }) -> doc (jsPDF)
// tickets: [{ status, assignedTo, assignedToName, guestName, ticketNumber, usedAt }]
const BORDO = [153, 53, 86];
const ROSA = [244, 192, 209];
const GRIS = [110, 110, 110];
const toDate = (v) => (v?.toDate ? v.toDate() : v?.seconds ? new Date(v.seconds * 1000) : v ? new Date(v) : null);
const two = (n) => String(n).padStart(2, '0');
const hhmm = (d) => (d ? `${two(d.getHours())}:${two(d.getMinutes())}` : '');
const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const fmtDate = (s) => { const [y, m, d] = String(s || '').split('-'); return d ? `${d}/${m}/${y}` : ''; };

export function computeAsistencia(event, tickets) {
  const participants = Array.isArray(event?.participants) ? event.participants : [];
  const nameById = new Map(participants.map((p) => [p.id || p.studentId, p.name || p.studentName]));
  const valid = tickets.filter((t) => t.status === 'active' || t.status === 'used');
  const by = new Map();
  for (const t of valid) {
    const sid = t.assignedTo || 'sin-alumno';
    if (!by.has(sid)) by.set(sid, { sid, name: (nameById.get(sid) || t.assignedToName || 'Sin alumno').trim(), sold: 0, used: 0, guests: [], missing: [] });
    const r = by.get(sid);
    r.sold++;
    const g = { n: t.ticketNumber, guest: String(t.guestName || '').trim(), at: toDate(t.usedAt) };
    if (t.status === 'used') { r.used++; r.guests.push(g); } else r.missing.push(g);
  }
  const rows = [...by.values()].map((r) => ({ ...r, rate: pct(r.used, r.sold), guests: r.guests.sort((a, b) => (a.at?.getTime() || 0) - (b.at?.getTime() || 0)), missing: r.missing.sort((a, b) => (a.n || 0) - (b.n || 0)) }))
    .sort((a, b) => b.used - a.used || b.sold - a.sold || a.name.localeCompare(b.name, 'es'));
  const allTimes = valid.filter((t) => t.status === 'used').map((t) => toDate(t.usedAt)).filter(Boolean);
  const times = allTimes.filter((d) => !event?.date || ymd(d) === event.date).sort((a, b) => a - b);
  const buckets = [];
  if (times.length) {
    const start = new Date(times[0]); start.setMinutes(Math.floor(start.getMinutes() / 15) * 15, 0, 0);
    const end = times[times.length - 1];
    for (let t = new Date(start); t <= end; t = new Date(t.getTime() + 15 * 60000)) buckets.push({ from: new Date(t), n: 0 });
    for (const x of times) { const i = Math.floor((x - start) / (15 * 60000)); if (buckets[i]) buckets[i].n++; }
  }
  const peak = buckets.reduce((m, b) => (b.n > (m?.n || 0) ? b : m), null);
  const sold = valid.length, used = valid.filter((t) => t.status === 'used').length;
  return {
    rows, sold, used, missing: sold - used, rate: pct(used, sold), buckets, peak, otherDay: allTimes.length - times.length, dayCount: times.length,
    first: times[0], last: times[times.length - 1], named: valid.filter((t) => String(t.guestName || '').trim()).length,
    students: rows.filter((r) => r.sid !== 'sin-alumno').length, perfect: rows.filter((r) => r.sold > 0 && r.used === r.sold).length,
  };
}

export function buildAsistenciaPdf(jsPDF, { event, tickets, generatedAt = new Date() }) {
  const a = computeAsistencia(event, tickets);
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const L = 44, R = W - 44, CW = R - L;
  let y = 0;
  const title = event?.title || 'Muestra';
  const sub = `${fmtDate(event?.date)}${event?.startTime ? ` · ${event.startTime} hs` : ''}${event?.location ? ` · ${event.location}` : ''}`;

  const header = (t) => {
    doc.setFillColor(...BORDO); doc.rect(0, 0, W, 64, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
    doc.text(t, L, 30);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    doc.text(`${title} — ${sub}`, L, 48, { maxWidth: CW });
    doc.setTextColor(0, 0, 0);
    y = 90;
  };
  const newPage = (t) => { doc.addPage(); header(t); };
  const ensure = (h, t) => { if (y + h > H - 50) newPage(t); };
  const h2 = (t) => { doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...BORDO); doc.text(t, L, y); doc.setTextColor(0, 0, 0); y += 18; };
  const small = (t, color = GRIS) => { doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...color); doc.text(t, L, y, { maxWidth: CW }); doc.setTextColor(0, 0, 0); };

  // ---------- Página 1: resumen ----------
  header('Asistencia a la muestra');
  const kpis = [['Entradas vendidas', String(a.sold)], ['Personas que entraron', String(a.used)], ['Asistencia', `${a.rate}%`], ['No vinieron', String(a.missing)]];
  const kw = (CW - 3 * 10) / 4;
  kpis.forEach(([l, v], i) => {
    const x = L + i * (kw + 10);
    doc.setFillColor(248, 243, 245); doc.roundedRect(x, y, kw, 64, 8, 8, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(22); doc.setTextColor(...(i === 1 ? [31, 122, 77] : i === 2 ? BORDO : [30, 30, 30]));
    doc.text(v, x + kw / 2, y + 32, { align: 'center' });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRIS);
    doc.text(l, x + kw / 2, y + 50, { align: 'center' });
  });
  doc.setTextColor(0, 0, 0); y += 88;

  h2('Datos destacados');
  const top = a.rows.filter((r) => r.sid !== 'sin-alumno');
  const facts = [
    `${a.students} alumnos vendieron entradas; ${a.perfect} tuvieron el 100% de sus invitados presentes.`,
    top[0] ? `Quien más invitados llevó: ${top[0].name} (${top[0].used} de ${top[0].sold}).` : '',
    a.first ? `Primer ingreso ${hhmm(a.first)} hs · último ingreso ${hhmm(a.last)} hs.` : '',
    a.peak ? `Momento de más ingresos: de ${hhmm(a.peak.from)} a ${hhmm(new Date(a.peak.from.getTime() + 15 * 60000))} hs, con ${a.peak.n} personas.` : '',
    `${a.named} de ${a.sold} entradas tenían el nombre del invitado cargado.`,
    a.otherDay ? `${a.otherDay} entrada(s) escaneadas otro día (pruebas del escáner) no se cuentan en los horarios.` : '',
  ].filter(Boolean);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5);
  for (const f of facts) { const lines = doc.splitTextToSize(`•  ${f}`, CW); doc.text(lines, L, y); y += lines.length * 14 + 2; }
  y += 10;

  h2('Ranking: quién llevó más invitados');
  const rk = top.slice(0, 10);
  doc.setFontSize(10);
  rk.forEach((r, i) => {
    doc.setFont('helvetica', 'bold'); doc.text(`${i + 1}.`, L, y);
    doc.setFont('helvetica', 'normal'); doc.text(r.name, L + 22, y);
    doc.text(`${r.used} de ${r.sold}`, R - 70, y, { align: 'right' });
    doc.setTextColor(...(r.rate >= 80 ? [31, 122, 77] : r.rate >= 50 ? [138, 90, 6] : [180, 30, 30])); doc.text(`${r.rate}%`, R, y, { align: 'right' }); doc.setTextColor(0, 0, 0);
    y += 16;
  });

  // ---------- Página 2: gráfico por alumno ----------
  newPage('Invitados por alumno');
  h2('Entradas vendidas y personas que entraron');
  doc.setFontSize(8.5);
  doc.setFillColor(...BORDO); doc.rect(L, y - 7, 10, 7, 'F'); doc.setTextColor(...GRIS); doc.text('Entraron', L + 14, y);
  doc.setFillColor(...ROSA); doc.rect(L + 70, y - 7, 10, 7, 'F'); doc.text('No vinieron', L + 84, y); doc.setTextColor(0, 0, 0);
  y += 14;
  const nameW = 150, numW = 70, barW = CW - nameW - numW;
  const maxSold = Math.max(1, ...a.rows.map((r) => r.sold));
  const rowH = Math.max(12, Math.min(20, (H - 50 - y) / Math.max(1, a.rows.length)));
  for (const r of a.rows) {
    ensure(rowH, 'Invitados por alumno');
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    doc.text(doc.splitTextToSize(r.name, nameW - 6)[0], L, y + rowH * 0.6);
    const wSold = (r.sold / maxSold) * barW, wUsed = (r.used / maxSold) * barW;
    doc.setFillColor(...ROSA); doc.rect(L + nameW, y + 2, wSold, rowH - 5, 'F');
    doc.setFillColor(...BORDO); doc.rect(L + nameW, y + 2, wUsed, rowH - 5, 'F');
    doc.setFontSize(8.5); doc.text(`${r.used}/${r.sold} · ${r.rate}%`, R, y + rowH * 0.6, { align: 'right' });
    y += rowH;
  }

  // ---------- Página 3: horarios ----------
  if (a.buckets.length) {
    newPage('Horarios de ingreso');
    h2('Personas que entraron cada 15 minutos');
    const chH = 220, base = y + chH;
    const maxB = Math.max(1, ...a.buckets.map((b) => b.n));
    const bw = CW / a.buckets.length;
    doc.setDrawColor(220, 220, 220); doc.line(L, base, R, base);
    a.buckets.forEach((b, i) => {
      const h = (b.n / maxB) * (chH - 20);
      const x = L + i * bw + bw * 0.15;
      doc.setFillColor(...BORDO); if (h > 0) doc.rect(x, base - h, bw * 0.7, h, 'F');
      doc.setFontSize(8); doc.setTextColor(40, 40, 40);
      if (b.n) doc.text(String(b.n), x + bw * 0.35, base - h - 4, { align: 'center' });
      doc.setTextColor(...GRIS); doc.text(hhmm(b.from), x + bw * 0.35, base + 12, { align: 'center' });
    });
    doc.setTextColor(0, 0, 0);
    y = base + 36;
    h2('Detalle');
    doc.setFontSize(10);
    let acc = 0;
    for (const b of a.buckets) {
      acc += b.n;
      ensure(15, 'Horarios de ingreso');
      doc.setFont('helvetica', 'normal');
      doc.text(`${hhmm(b.from)} a ${hhmm(new Date(b.from.getTime() + 15 * 60000))} hs`, L, y);
      doc.text(`${b.n} ${b.n === 1 ? 'persona' : 'personas'}`, L + 170, y);
      doc.setTextColor(...GRIS); doc.text(`acumulado ${acc} (${pct(acc, a.dayCount)}%)`, L + 260, y); doc.setTextColor(0, 0, 0);
      y += 15;
    }
  }

  // ---------- Listado de invitados ----------
  newPage('Invitados por alumno: listado');
  for (const r of [...a.rows].sort((x, z) => x.name.localeCompare(z.name, 'es'))) {
    ensure(40, 'Invitados por alumno: listado');
    doc.setFillColor(248, 243, 245); doc.rect(L, y - 12, CW, 18, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); doc.setTextColor(...BORDO);
    doc.text(r.name, L + 6, y);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(60, 60, 60);
    doc.text(`entraron ${r.used} de ${r.sold} (${r.rate}%)`, R - 6, y, { align: 'right' });
    doc.setTextColor(0, 0, 0); y += 18;
    doc.setFontSize(9);
    for (const g of r.guests) {
      ensure(13, 'Invitados por alumno: listado');
      doc.text(`N° ${g.n ?? '-'}`, L + 6, y);
      doc.text(g.guest || '(sin nombre)', L + 60, y, { maxWidth: CW - 170 });
      doc.setTextColor(31, 122, 77); doc.text(`entró ${hhmm(g.at)}`, R - 6, y, { align: 'right' }); doc.setTextColor(0, 0, 0);
      y += 13;
    }
    for (const g of r.missing) {
      ensure(13, 'Invitados por alumno: listado');
      doc.setTextColor(150, 150, 150);
      doc.text(`N° ${g.n ?? '-'}`, L + 6, y);
      doc.text(g.guest || '(sin nombre)', L + 60, y, { maxWidth: CW - 170 });
      doc.text('no vino', R - 6, y, { align: 'right' });
      doc.setTextColor(0, 0, 0); y += 13;
    }
    y += 10;
  }

  // pie con número de página
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); doc.setFontSize(8); doc.setTextColor(...GRIS);
    doc.text(`Estudio de Canto Sandra Paloschi · generado el ${generatedAt.toLocaleDateString('es-AR')}`, L, H - 24);
    doc.text(`${i} / ${n}`, R, H - 24, { align: 'right' });
  }
  return doc;
}
