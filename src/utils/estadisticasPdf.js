// PDF de las Estadísticas del estudio (jsPDF). Recibe el mismo objeto `data`
// que arma EstadisticasModal (AdminInsights.jsx).
const BORDO = [153, 53, 86];
const GRIS = [110, 110, 110];
const COLORS = { paid: BORDO, active: [14, 165, 233], classes: [245, 158, 11], att: [16, 185, 129], altas: [139, 92, 246] };
const DAY = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const money = (v) => `$ ${Math.round(v || 0).toLocaleString('es-AR')}`;
const kfmt = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : String(Math.round(v)));
const TYPE_RGB = { Individual: [96, 165, 250], Grupal: [245, 158, 11], Coral: [244, 114, 182], 'Armonía': [167, 139, 250] };

export function buildEstadisticasPdf(jsPDF, data) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const L = 44, R = W - 44, CW = R - L;
  const now = new Date();
  let y = 0;

  const header = () => {
    doc.setFillColor(...BORDO); doc.rect(0, 0, W, 64, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
    doc.text('Estadísticas del estudio', L, 30);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    doc.text(`Últimos 12 meses (${data.months[0].label} a ${data.months[11].label}) · el mes actual todavía no terminó`, L, 48);
    doc.setTextColor(0, 0, 0); y = 88;
  };
  const ensure = (h) => { if (y + h > H - 50) { doc.addPage(); header(); } };
  const h2 = (t) => { doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); doc.setTextColor(...BORDO); doc.text(t, L, y); doc.setTextColor(0, 0, 0); y += 14; };
  const note = (t) => { doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRIS); doc.text(t, L, y, { maxWidth: CW }); doc.setTextColor(0, 0, 0); y += 14; };

  const bars = (title, series, color, fmt = (v) => String(v), subtitle) => {
    const ch = 120;
    ensure(ch + 70);
    h2(title);
    const max = Math.max(1, ...series.map(s => s.v));
    const n = series.length, gap = 6, bw = (CW - gap * (n - 1)) / n;
    const base = y + ch;
    doc.setDrawColor(220, 220, 220); doc.line(L, base, R, base);
    series.forEach((s, i) => {
      const x = L + i * (bw + gap);
      const h = (s.v / max) * (ch - 14);
      if (h > 0) {
        const c = s.current ? color.map(v => Math.round(v + (255 - v) * 0.45)) : color;
        doc.setFillColor(...c); doc.rect(x, base - h, bw, h, 'F');
        doc.setFontSize(7.5); doc.setTextColor(60, 60, 60);
        doc.text(fmt(s.v), x + bw / 2, base - h - 3, { align: 'center' });
      }
      doc.setFontSize(7.5); doc.setTextColor(...GRIS);
      doc.text(s.label, x + bw / 2, base + 11, { align: 'center' });
    });
    doc.setTextColor(0, 0, 0);
    y = base + 24;
    if (subtitle) note(subtitle);
    y += 8;
  };

  header();
  // KPIs
  const kpis = [
    [money(data.total12), 'Cobrado (11 meses cerrados)'],
    [money(data.avg), 'Promedio por mes'],
    [String(data.curActive), `Alumnos con clases este mes (${data.curActive - data.prevActive >= 0 ? '+' : ''}${data.curActive - data.prevActive})`],
    [String(data.activeNow), 'Alumnos activos en la lista'],
  ];
  const kw = (CW - 3 * 8) / 4;
  kpis.forEach(([v, l], i) => {
    const x = L + i * (kw + 8);
    doc.setFillColor(246, 243, 244); doc.roundedRect(x, y, kw, 52, 6, 6, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.setTextColor(30, 30, 30); doc.text(v, x + 8, y + 22);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...GRIS); doc.text(l, x + 8, y + 36, { maxWidth: kw - 14 });
  });
  doc.setTextColor(0, 0, 0); y += 74;

  bars('Cobrado por mes', data.paid, COLORS.paid, kfmt, 'Por el mes al que corresponde el cobro (abonos y clases sueltas), igual que el Panel de hoy.');
  bars('Alumnos con clases por mes', data.active, COLORS.active);
  bars('Clases dadas por mes', data.classes, COLORS.classes);
  bars('Asistencia por mes (%)', data.att, COLORS.att, (v) => `${v}%`, 'Presentes sobre clases marcadas (presente o ausente).');
  bars('Alumnos nuevos por mes', data.altas, COLORS.altas, String, 'Según la fecha en que se cargó cada alumno.');

  // Tabla mensual
  ensure(60 + 13 * 14);
  h2('Detalle por mes');
  const cols = [['Mes', L], ['Cobrado', L + 150], ['Alumnos', L + 240], ['Clases', L + 310], ['Asistencia', L + 380], ['Nuevos', L + 460]];
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9);
  cols.forEach(([t, x]) => doc.text(t, x, y)); y += 6;
  doc.setDrawColor(220, 220, 220); doc.line(L, y, R, y); y += 12;
  doc.setFont('helvetica', 'normal');
  data.months.forEach((m, i) => {
    const vals = [m.label + (m.current ? ' (en curso)' : ''), money(data.paid[i].v), String(data.active[i].v), String(data.classes[i].v), data.att[i].v ? `${data.att[i].v}%` : '—', String(data.altas[i].v)];
    vals.forEach((v, j) => doc.text(v, cols[j][1], y));
    y += 14;
  });
  y += 10;

  // Mapa de calor
  const hours = [12, 13, 14, 15, 16, 17, 18, 19, 20];
  ensure(40 + 7 * 22);
  h2('Horarios más usados (últimas 8 semanas)');
  const cw = 46, rh = 20, x0 = L + 40;
  doc.setFontSize(8); doc.setTextColor(...GRIS);
  hours.forEach((h, j) => doc.text(`${h}h`, x0 + j * cw + cw / 2, y + 2, { align: 'center' }));
  y += 8;
  [1, 2, 3, 4, 5, 6].forEach(d => {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(60, 60, 60); doc.text(DAY[d], L, y + 13);
    hours.forEach((h, j) => {
      const n = data.heat[`${d}|${h}`] || 0, a = n ? 0.12 + 0.88 * (n / data.heatMax) : 0;
      const c = n ? BORDO.map(v => Math.round(255 - (255 - v) * a)) : [246, 243, 244];
      doc.setFillColor(...c); doc.roundedRect(x0 + j * cw + 1, y, cw - 2, rh - 2, 3, 3, 'F');
      if (n) { doc.setFont('helvetica', 'normal'); doc.setTextColor(...(a > 0.5 ? [255, 255, 255] : [60, 60, 60])); doc.text(String(n), x0 + j * cw + cw / 2, y + 12, { align: 'center' }); }
    });
    y += rh;
  });
  doc.setTextColor(0, 0, 0); y += 18;

  // Tipo de clase
  const entries = Object.entries(data.typeCount);
  const tot = entries.reduce((a, [, n]) => a + n, 0) || 1;
  ensure(70);
  h2('Tipo de clase (últimas 8 semanas)');
  let x = L;
  entries.forEach(([t, n]) => { const w = (n / tot) * CW; doc.setFillColor(...(TYPE_RGB[t] || [180, 180, 180])); doc.rect(x, y, w, 12, 'F'); x += w; });
  y += 26;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.text(entries.map(([t, n]) => `${t}: ${n} (${Math.round((n / tot) * 100)}%)`).join('   ·   '), L, y, { maxWidth: CW });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...GRIS);
    doc.text(`Estudio de Canto Sandra Paloschi · generado el ${now.toLocaleDateString('es-AR')} ${now.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}`, L, H - 24);
    doc.text(`${i} / ${pages}`, R, H - 24, { align: 'right' });
  }
  return doc;
}
