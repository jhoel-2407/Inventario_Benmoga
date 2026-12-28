import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, Barcode, Boxes, CheckCircle2, ClipboardList, HelpCircle, RefreshCw } from 'lucide-react';
import { api } from '../lib/api.js';
import Notice from '../components/Notice.jsx';
import Card from '../components/Card.jsx';
import Stat from '../components/Stat.jsx';
import Empty from '../components/Empty.jsx';

const COLORES = {
  ok: '#16804a',
  faltante: '#be123c',
  sobrante: '#c2410c',
  sinConteo: '#64748b',
  confirmado: '#0f766e',
  pendiente: '#d97706',
  identificado: '#1d4ed8',
  sinIdentificar: '#94a3b8',
};

function BarraSimple({ etiqueta, valor, total, color }) {
  const pct = total > 0 ? Math.min(100, Math.round((valor / total) * 100)) : 0;
  return <div style={{ marginBottom: 10 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
      <span>{etiqueta}</span><b>{valor.toLocaleString('es-CO')} <span className="muted small">({pct}%)</span></b>
    </div>
    <div style={{ height: 10, background: '#e5e7eb', borderRadius: 6, overflow: 'hidden' }}>
      <div style={{ height: '100%', width: `${pct}%`, background: color, borderRadius: 6, transition: 'width .3s' }} />
    </div>
  </div>;
}

function DonaNA({ identificados, sinIdentificar, unidadesIdentificadas }) {
  const total = identificados + sinIdentificar;
  const r = 54, c = 2 * Math.PI * r;
  const fracId = total > 0 ? identificados / total : 0;
  return <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
    <svg width="140" height="140" viewBox="0 0 140 140" role="img" aria-label="Estado de identificación de N/A">
      <circle cx="70" cy="70" r={r} fill="none" stroke={total > 0 ? COLORES.sinIdentificar : '#e5e7eb'} strokeWidth="18" />
      {total > 0 && identificados > 0 && (
        <circle cx="70" cy="70" r={r} fill="none" stroke={COLORES.identificado} strokeWidth="18"
          strokeDasharray={`${c * fracId} ${c}`} strokeLinecap="butt" transform="rotate(-90 70 70)" />
      )}
      <text x="70" y="66" textAnchor="middle" fontSize="22" fontWeight="700">{total.toLocaleString('es-CO')}</text>
      <text x="70" y="84" textAnchor="middle" fontSize="11" fill="#6b7280">códigos N/A</text>
    </svg>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
      <span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: COLORES.identificado, marginRight: 6 }} />Identificados: <b>{identificados.toLocaleString('es-CO')}</b></span>
      <span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: COLORES.sinIdentificar, marginRight: 6 }} />Sin identificar: <b>{sinIdentificar.toLocaleString('es-CO')}</b></span>
      <span className="muted small">Unidades identificadas: <b>{unidadesIdentificadas.toLocaleString('es-CO')}</b></span>
    </div>
  </div>;
}

function Analitica({ local }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const timerRef = useRef(null);

  const load = useCallback(async () => {
    if (!local?.id) { setLoading(false); return; }
    try {
      const d = await api(`/api/analitica/inventario-actual?localId=${local.id}`);
      setData(d);
      setError('');
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [local?.id]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const handler = (e) => {
      const ev = e.detail;
      if (!ev || !['escaneo', 'novedad', 'escaneo_eliminado', 'identificacion_codigo', 'sobrante_confirmado', 'sesion', 'zona_finalizada'].includes(ev.tipo)) return;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(load, 600);
    };
    window.addEventListener('levis:realtime', handler);
    return () => { window.removeEventListener('levis:realtime', handler); if (timerRef.current) clearTimeout(timerRef.current); };
  }, [load]);

  const ind = data?.indicadores || {};
  const est = data?.estados || {};
  const na = data?.na || {};
  const sob = data?.sobrantes || {};
  const exactitud = ind.exactitud == null ? 'N/D' : `${ind.exactitud.toLocaleString('es-CO')} %`;
  const maxDiferencias = Math.max(ind.faltantes || 0, sob.confirmados || 0, sob.pendientes || 0);
  const maxEstados = Math.max(est.ok || 0, est.faltante || 0, est.sobrante || 0, est.sinConteo || 0);
  const avisos = sob.advertencias || [];

  return <div className="page-stack">
    <div className="page-heading">
      <div><p className="eyebrow">ANALÍTICA</p><h1>Analítica del inventario actual</h1><p className="muted">Indicadores del inventario activo de {local?.nombre || 'la tienda seleccionada'}. Se actualizan en tiempo real.</p></div>
      <div className="heading-actions">
        {data?.actualizadoEn && <span className="muted small">Actualizado: {new Date(data.actualizadoEn).toLocaleTimeString('es-CO')}</span>}
        <button className="btn secondary" onClick={load}><RefreshCw size={16}/> Actualizar</button>
      </div>
    </div>
    {error && <Notice type="error" message={error} onClose={() => setError('')} />}
    {loading ? <Card><div className="loading-inline"><span className="spinner"/> Cargando analítica…</div></Card>
      : !data?.inventario ? <Empty icon={ClipboardList} title="Sin inventario activo" text="Importa y activa el archivo maestra de esta tienda para consultar la analítica." />
      : <>
        <div className="stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
          <Stat icon={Boxes} label="Unidades en maestra" value={(ind.unidadesMaestra || 0).toLocaleString('es-CO')} sub="Existencia esperada" />
          <Stat icon={Barcode} label="Unidades escaneadas" value={(ind.unidadesEscaneadas || 0).toLocaleString('es-CO')} sub="Conteo físico total" />
          <Stat icon={Activity} label="Diferencia neta" value={ind.diferenciaNeta > 0 ? `+${ind.diferenciaNeta}` : (ind.diferenciaNeta || 0).toLocaleString('es-CO')} sub="Contado − maestra" />
          <Stat icon={AlertTriangle} label="Unidades faltantes" value={(ind.faltantes || 0).toLocaleString('es-CO')} sub="Suma por código" />
          <Stat icon={CheckCircle2} label="Unidades sobrantes" value={(ind.sobrantes || 0).toLocaleString('es-CO')} sub="Suma por código" />
          <Stat icon={Activity} label="Exactitud" value={exactitud}
            sub={<span title="Exactitud = Σ mín(existencia, contado) / Σ máx(existencia, contado) × 100. Calculada por código de barras individual, sin compensar faltantes con sobrantes.">Por unidades <HelpCircle size={12} style={{ verticalAlign: 'middle' }} /></span>} />
          <Stat icon={CheckCircle2} label="Sobrantes confirmados" value={(ind.sobrantesConfirmados || 0).toLocaleString('es-CO')} sub="Verificados físicamente" />
          <Stat icon={AlertTriangle} label="Sobrantes pendientes" value={(ind.sobrantesPendientes || 0).toLocaleString('es-CO')} sub="Pendientes de revisión" />
        </div>

        {avisos.length > 0 && <Notice type="warning" message={`Inconsistencia: ${avisos.length} código(s) con sobrantes confirmados por encima de lo detectado. Ajusta las confirmaciones en el comparativo.`} />}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
          <Card>
            <div className="card-heading"><div><h3>Diferencias de inventario</h3><p className="muted">Faltantes y sobrantes excluyentes por unidad</p></div></div>
            {maxDiferencias === 0 ? <p className="empty-inline">Sin diferencias registradas.</p> : <>
              <BarraSimple etiqueta="Faltantes" valor={ind.faltantes || 0} total={maxDiferencias} color={COLORES.faltante} />
              <BarraSimple etiqueta="Sobrantes confirmados" valor={sob.confirmados || 0} total={maxDiferencias} color={COLORES.confirmado} />
              <BarraSimple etiqueta="Sobrantes pendientes" valor={sob.pendientes || 0} total={maxDiferencias} color={COLORES.pendiente} />
            </>}
          </Card>
          <Card>
            <div className="card-heading"><div><h3>Estado de los N/A</h3><p className="muted">Códigos desconocidos: {(na.codigosDistintos || 0).toLocaleString('es-CO')} · Unidades: {(na.unidades || 0).toLocaleString('es-CO')}</p></div></div>
            <DonaNA identificados={na.identificados || 0} sinIdentificar={na.sinIdentificar || 0} unidadesIdentificadas={na.unidadesIdentificadas || 0} />
            <p className="muted small" style={{ marginTop: 10 }}>Unidades identificadas: <b>{(na.unidadesIdentificadas || 0).toLocaleString('es-CO')}</b> · Pendientes de identificación: <b>{(na.unidadesSinIdentificar || 0).toLocaleString('es-CO')}</b></p>
          </Card>
          <Card>
            <div className="card-heading"><div><h3>Estado cuantitativo de los códigos</h3><p className="muted">Distribución independiente de la identificación</p></div></div>
            {maxEstados === 0 ? <p className="empty-inline">Sin códigos en el inventario.</p> : <>
              <BarraSimple etiqueta="Exactos" valor={est.ok || 0} total={maxEstados} color={COLORES.ok} />
              <BarraSimple etiqueta="Faltantes" valor={est.faltante || 0} total={maxEstados} color={COLORES.faltante} />
              <BarraSimple etiqueta="Sobrantes" valor={est.sobrante || 0} total={maxEstados} color={COLORES.sobrante} />
              <BarraSimple etiqueta="Sin conteo" valor={est.sinConteo || 0} total={maxEstados} color={COLORES.sinConteo} />
            </>}
          </Card>
        </div>
      </>}
  </div>;
}

export default Analitica;
