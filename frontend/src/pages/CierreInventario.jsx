import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Barcode, CheckCircle2, ClipboardList, Download, RefreshCw, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api.js';
import { filtrosParaVista, POR_PAGINA_CIERRE, aplicarFiltrosCierre, paginarCierre } from '../lib/cierreFiltros.js';
import Notice from '../components/Notice.jsx';
import Card from '../components/Card.jsx';
import Stat from '../components/Stat.jsx';
import Empty from '../components/Empty.jsx';

const fmt = (n) => (Number(n) || 0).toLocaleString('es-CO');
const fecha = (v) => (v ? new Date(v).toLocaleString('es-CO') : '—');

function CierreInventario({ local }) {
  const { id: informeId } = useParams();
  const navigate = useNavigate();
  const historico = !!informeId;
  const [datos, setDatos] = useState(null);
  const [extra, setExtra] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [vista, setVista] = useState('REFERENCIA');
  const [filtro, setFiltro] = useState('TODOS');
  const [q, setQ] = useState('');
  const [orden, setOrden] = useState('faltantes');
  const [pagina, setPagina] = useState(1);
  const [refAbierta, setRefAbierta] = useState(null);
  const [modalFinalizar, setModalFinalizar] = useState(false);
  const [confirmarPendientes, setConfirmarPendientes] = useState(false);
  const [finalizando, setFinalizando] = useState(false);
  const timerRef = useRef(null);
  const primerEventoRef = useRef(0);
  const secuenciaRef = useRef(0);

  const cargar = useCallback(async () => {
    const secuencia = ++secuenciaRef.current;
    if (historico) {
      const r = await api(`/api/cierre/informe/${informeId}`);
      if (secuencia !== secuenciaRef.current) return;
      setDatos(r.datos);
      setExtra({ historico: true, generadoEn: r.generadoEn, cerradoPorId: r.cerradoPorId });
    } else {
      if (!local?.id) { setLoading(false); return; }
      const r = await api(`/api/cierre/vista-previa?localId=${local.id}`);
      if (secuencia !== secuenciaRef.current) return;
      setDatos(r);
      setExtra({ puedeFinalizar: r.puedeFinalizar, bloqueos: r.bloqueos, requiereConfirmacionNovedades: r.requiereConfirmacionNovedades });
    }
    setError('');
    setLoading(false);
  }, [historico, informeId, local?.id]);

  useEffect(() => {
    setLoading(true);
    setConfirmarPendientes(false);
    cargar().catch((e) => { setError(e.message); setLoading(false); });
  }, [cargar]);

  useEffect(() => {
    if (historico) return undefined;
    const handler = (e) => {
      const ev = e.detail;
      if (!ev || !['escaneo', 'novedad', 'escaneo_eliminado', 'identificacion_codigo', 'sobrante_confirmado', 'sesion', 'zona_finalizada', 'inventario_cerrado'].includes(ev.tipo)) return;
      const ahora = Date.now();
      if (!primerEventoRef.current) primerEventoRef.current = ahora;
      // Debounce con espera máxima: los eventos continuos no reinician
      // indefinidamente el temporizador ni dejan de actualizar la vista.
      if (timerRef.current) clearTimeout(timerRef.current);
      const espera = ev.tipo === 'inventario_cerrado' ? 0 : Math.min(600, Math.max(0, 2500 - (ahora - primerEventoRef.current)));
      timerRef.current = setTimeout(() => {
        primerEventoRef.current = 0;
        cargar().catch((err) => setError(err.message));
      }, espera);
    };
    window.addEventListener('levis:realtime', handler);
    return () => { window.removeEventListener('levis:realtime', handler); if (timerRef.current) clearTimeout(timerRef.current); primerEventoRef.current = 0; };
  }, [cargar, historico]);

  useEffect(() => { setPagina(1); }, [vista, filtro, q, orden]);
  useEffect(() => { if (vista === 'CODIGO' && filtro === 'MIXTAS') setFiltro('TODOS'); }, [vista, filtro]);

  // Cualquier cambio del informe vigente exige confirmar de nuevo los pendientes.
  const firmaPendientes = JSON.stringify({
    inventarioId: datos?.inventario?.id,
    requiere: extra.requiereConfirmacionNovedades,
    pen: datos?.novedadesPendientes,
  });
  useEffect(() => { setConfirmarPendientes(false); }, [firmaPendientes]);

  const abrirModal = () => { setConfirmarPendientes(false); setError(''); setModalFinalizar(true); };
  const cerrarModal = () => { setConfirmarPendientes(false); setModalFinalizar(false); };

  const finalizar = async () => {
    if (finalizando) return;
    setFinalizando(true);
    try {
      await api('/api/cierre/finalizar', {
        method: 'POST',
        body: JSON.stringify({
          inventarioId: datos.inventario.id,
          localId: datos.tienda.id,
          confirmarNovedadesPendientes: confirmarPendientes,
        }),
      });
      setConfirmarPendientes(false);
      setModalFinalizar(false);
      navigate('/inventarios', { state: { cierreExitoso: datos.inventario.nombre } });
    } catch (e) {
      setError(e.message);
      setConfirmarPendientes(false);
      setModalFinalizar(false);
      cargar().catch(() => {});
    } finally { setFinalizando(false); }
  };

  const descargarDefinitivo = async () => {
    try {
      const r = await fetch(`/api/inventarios/${datos.inventario.id}/reporte.xlsx`, { credentials: 'include' });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'No se pudo descargar el Excel.');
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `comparativo-final-${datos.inventario.id}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setError(e.message); }
  };

  const res = datos?.resumen || {};
  const porCodigo = datos?.porCodigo || [];
  const porReferencia = datos?.porReferencia || [];
  const codigosPorRef = useMemo(() => {
    const m = new Map();
    for (const c of porCodigo) {
      const arr = m.get(c.referencia) || [];
      arr.push(c);
      m.set(c.referencia, arr);
    }
    return m;
  }, [porCodigo]);

  useEffect(() => {
    if (vista !== 'REFERENCIA' || !q.trim()) return;
    const needle = q.trim().toLowerCase();
    for (const [ref, codigos] of codigosPorRef) {
      if (codigos.some((c) => String(c.codigoBarras || '').toLowerCase() === needle)) {
        setRefAbierta(ref);
        break;
      }
    }
  }, [vista, q, codigosPorRef]);

  const filas = useMemo(() => aplicarFiltrosCierre({
    vista, porReferencia, porCodigo, codigosPorRef, filtro, texto: q, orden,
  }), [vista, porReferencia, porCodigo, codigosPorRef, filtro, q, orden]);

  const { totalPaginas, paginaActual, visibles } = paginarCierre(filas, pagina);
  const avisos = datos?.advertencias || [];
  const pen = datos?.novedadesPendientes || {};
  const cierreFormal = !!datos?.inventario?.fechaCierre || datos?.inventario?.estado === 'CERRADO' || historico || extra.historico;
  const motivosBloqueo = [
    ...(extra.bloqueos || []),
    ...(cierreFormal ? ['El inventario ya está cerrado.'] : []),
  ];
  const puedeFinalizar = !loading && !!datos?.inventario?.id && !finalizando && !cierreFormal
    && extra.puedeFinalizar !== false && motivosBloqueo.length === 0;
  const filtrosVisibles = filtrosParaVista(vista);

  return <div className="page-stack">
    <div className="page-heading">
      <div>
        <p className="eyebrow">{historico ? 'HISTORIAL DE CIERRE' : 'PREPARACIÓN DE CIERRE'}</p>
        <h1>{historico ? 'Informe de cierre' : 'Preparar cierre de inventario'}</h1>
        <p className="muted">{datos ? `${datos.tienda.nombre} · ${datos.inventario.nombre} (ID ${datos.inventario.id})` : 'Cargando datos del inventario…'}</p>
      </div>
      <div className="heading-actions">
        <button className="btn secondary" onClick={() => navigate(historico ? '/inventarios' : '/comparativo')}><ArrowLeft size={16}/> {historico ? 'Volver al historial' : 'Volver al comparativo'}</button>
        {cierreFormal && <button className="btn primary" data-testid="descargar-comparativo-final" onClick={descargarDefinitivo}><Download size={16}/> Descargar comparativo final</button>}
        {!historico && !cierreFormal && <button className="btn secondary" onClick={() => cargar().catch((e) => setError(e.message))}><RefreshCw size={16}/> Actualizar</button>}
        {!historico && !cierreFormal && <button className="btn primary" data-testid="finalizar-inventario" disabled={!puedeFinalizar} title={motivosBloqueo.join(' ') || undefined} onClick={abrirModal}><ShieldCheck size={16}/> Finalizar inventario</button>}
      </div>
    </div>

    {error && <Notice type="error" message={error} onClose={() => setError('')} />}
    {loading ? <Card><div className="loading-inline"><span className="spinner"/> Cargando informe…</div></Card>
      : !datos ? <Empty icon={ClipboardList} title="Sin datos de cierre" text="No se pudo cargar el informe de cierre." />
      : <>
        <Card>
          <div className="cierre-meta">
            <div><span>Tienda</span><b>{datos.tienda.nombre}</b></div>
            <div><span>Inventario</span><b>{datos.inventario.nombre} · #{datos.inventario.id}</b></div>
            <div><span>Fecha del inventario</span><b>{fecha(datos.inventario.fechaInventario)}</b></div>
            <div><span>Estado</span><span className={`pill ${cierreFormal ? 'gray' : 'green'}`}>{cierreFormal ? 'CERRADO' : datos.inventario.estado}</span></div>
            <div><span>Generado</span><b>{fecha(extra.generadoEn || datos.generadoEn)}</b></div>
            <div><span>Responsable</span><b>{datos.inventario.cerradoPor?.nombre || '—'}</b></div>
          </div>
        </Card>

        <div className="cierre-stats-grid" data-testid="cierre-resumen">
          <Stat icon={Barcode} label="Unidades en maestra" value={fmt(res.unidadesMaestra)} />
          <Stat icon={ClipboardList} label="Unidades escaneadas" value={fmt(res.unidadesEscaneadas)} />
          <Stat icon={AlertTriangle} label="Unidades faltantes" value={fmt(res.faltantes)} />
          <Stat icon={AlertTriangle} label="Sobrantes detectadas" value={fmt(res.sobrantes)} />
          <Stat icon={CheckCircle2} label="Sobrantes confirmados" value={fmt(res.sobrantesConfirmados)} />
          <Stat icon={AlertTriangle} label="Sobrantes pendientes" value={fmt(res.sobrantesPendientes)} />
          <Stat icon={ClipboardList} label="Diferencia neta" value={res.diferenciaNeta > 0 ? `+${fmt(res.diferenciaNeta)}` : fmt(res.diferenciaNeta)} />
          <Stat icon={Barcode} label="Referencias afectadas" value={fmt(res.referenciasAfectadas)} />
          <Stat icon={Barcode} label="Códigos afectados" value={fmt(res.codigosAfectados)} />
          <Stat icon={CheckCircle2} label="N/A identificados" value={fmt(res.naIdentificados)} sub={`${fmt(res.unidadesNaIdentificados)} unidades`} />
          <Stat icon={AlertTriangle} label="N/A sin identificar" value={fmt(res.naSinIdentificar)} sub={`${fmt(res.unidadesNaSinIdentificar)} unidades`} />
          <Stat icon={ClipboardList} label="Zonas terminadas / pendientes" value={`${datos.zonas.terminadas} / ${datos.zonas.pendientes}`} sub={`${datos.zonas.enConteo} en conteo`} />
        </div>

        {avisos.length > 0 && <Notice type="warning" message={`${avisos.length} confirmación(es) inconsistente(s): exceso sobre sobrantes disponibles o códigos sin lecturas. Regresa al comparativo para corregirlas antes de cerrar.`} />}

        <Card>
          <div className="card-heading"><div><h3>Verificaciones previas al cierre</h3><p className="muted">Los faltantes reales no impiden el cierre; las novedades pendientes requieren confirmación expresa.</p></div></div>
          <div className="cierre-checklist">
            <span className={`pill ${datos.zonas.enConteo === 0 && pen.sesionesActivas === 0 ? 'green' : 'red'}`}>Sesiones activas: {pen.sesionesActivas}</span>
            <span className={`pill ${datos.zonas.terminadas > 0 ? 'green' : 'gray'}`}>Zonas terminadas: {datos.zonas.terminadas}</span>
            <span className={`pill ${datos.zonas.pendientes > 0 ? 'amber' : 'green'}`}>Zonas pendientes: {datos.zonas.pendientes}</span>
            <span className={`pill ${datos.zonas.enConteo > 0 ? 'red' : 'green'}`}>Zonas en conteo: {datos.zonas.enConteo}</span>
            <span className={`pill ${pen.naSinIdentificar > 0 ? 'amber' : 'green'}`}>N/A sin identificar: {pen.naSinIdentificar}</span>
            <span className={`pill ${pen.sobrantesPendientes > 0 ? 'amber' : 'green'}`}>Sobrantes pendientes: {pen.sobrantesPendientes}</span>
            <span className={`pill ${pen.confirmacionesInconsistentes > 0 ? 'red' : 'green'}`}>Confirmaciones inconsistentes: {pen.confirmacionesInconsistentes}</span>
            <span className="pill gray">Faltantes: {fmt(res.faltantes)}</span>
            <span className="pill gray">Sobrantes: {fmt(res.sobrantes)}</span>
          </div>
          {!historico && !cierreFormal && <p className="muted small" style={{ marginTop: 10 }}>Verifica que no existan lecturas pendientes de envío en los dispositivos de escaneo antes de finalizar.</p>}
          {motivosBloqueo.length > 0 && <Notice type="error" message={motivosBloqueo.join(' ')} />}
        </Card>

        <Card>
          <div className="card-heading">
            <div><h3>Informe de diferencias</h3><p className="muted">{filas.length} {vista === 'REFERENCIA' ? 'referencias' : 'códigos'} · cálculo individual por código sin compensaciones</p></div>
            <div className="tabs" style={{ marginBottom: 0, borderBottom: 0, paddingBottom: 0 }}>
              <button type="button" className={vista === 'REFERENCIA' ? 'active' : ''} onClick={() => setVista('REFERENCIA')} data-testid="vista-referencia">Por referencia</button>
              <button type="button" className={vista === 'CODIGO' ? 'active' : ''} onClick={() => setVista('CODIGO')} data-testid="vista-codigo">Por código</button>
            </div>
          </div>
          <div className="cierre-filtros">
            {filtrosVisibles.map((f) => <button key={f.k} type="button" className={`user-chip ${filtro === f.k ? 'active' : ''}`} onClick={() => setFiltro(f.k)} data-testid={`filtro-${f.k.toLowerCase()}`}>{f.label}</button>)}
            {vista === 'CODIGO' && <span className="muted small">«Diferencias mixtas» aplica únicamente a la vista por referencia.</span>}
          </div>
          <div className="cierre-busqueda">
            <input type="search" placeholder="Buscar código, referencia o descripción…" value={q} onChange={(e) => setQ(e.target.value)} data-testid="buscar-cierre" />
            <select value={orden} onChange={(e) => setOrden(e.target.value)} data-testid="ordenar-cierre">
              <option value="faltantes">Mayor cantidad faltante</option>
              <option value="sobrantes">Mayor cantidad sobrante</option>
            </select>
          </div>
          {filas.length === 0 ? <p className="empty-inline" data-testid="sin-diferencias">No existen diferencias registradas para los filtros seleccionados.</p>
            : <div className="table-wrap"><table>
              <thead><tr>
                {vista === 'REFERENCIA'
                  ? <><th>Referencia</th><th>Descripción</th><th className="num">Códigos</th><th className="num">Maestra</th><th className="num">Contado</th><th className="num">Faltantes</th><th className="num">Sobrantes</th><th className="num">Confirmados</th><th className="num">Pendientes</th><th className="num">Neta</th><th>Estado</th></>
                  : <><th>Código</th><th>Referencia</th><th>Descripción / Atributos</th><th className="num">Maestra</th><th className="num">Contado</th><th className="num">Faltante</th><th className="num">Sobrante</th><th className="num">Confirmado</th><th className="num">Pendiente</th><th>Estado</th><th>Identificación</th><th>Zonas</th></>}
              </tr></thead>
              <tbody>
                {visibles.map((fila) => vista === 'REFERENCIA' ? <Fragment key={fila.referencia}>
                  <tr style={{ cursor: 'pointer' }} onClick={() => setRefAbierta(refAbierta === fila.referencia ? null : fila.referencia)} data-testid="fila-ref-cierre">
                    <td><b>{fila.referencia}</b></td><td>{fila.descripcion}</td>
                    <td className="num">{fila.codigos}</td><td className="num">{fmt(fila.existencia)}</td><td className="num">{fmt(fila.contado)}</td>
                    <td className="num dif-neg">{fmt(fila.faltantes)}</td><td className="num dif-pos">{fmt(fila.sobrantes)}</td>
                    <td className="num">{fmt(fila.sobrantesConfirmados)}</td><td className="num">{fmt(fila.sobrantesPendientes)}</td>
                    <td className="num">{fmt(fila.diferenciaNeta)}</td>
                    <td><span className={`pill ${fila.estado === 'DIFERENCIAS MIXTAS' || fila.estado === 'SOBRANTE' ? 'amber' : fila.estado === 'FALTANTE' ? 'red' : 'green'}`}>{fila.estado}</span></td>
                  </tr>
                  {refAbierta === fila.referencia && (codigosPorRef.get(fila.referencia) || []).map((c) => <tr key={c.codigoBarras} style={{ background: '#fafbfc' }}>
                    <td className="mono">{c.codigoBarras}</td><td colSpan={2}>{[c.item, c.descripcion, c.detalle1, c.detalle2, c.genero, c.estilo, c.subGrupo].filter(Boolean).join(' · ')}</td>
                    <td className="num">{fmt(c.existencia)}</td><td className="num">{fmt(c.contado)}</td>
                    <td className="num">{fmt(c.faltante)}</td><td className="num">{fmt(c.sobrante)}</td>
                    <td className="num">{fmt(c.sobrantesConfirmados)}</td><td className="num">{fmt(c.sobrantesPendientes)}</td>
                    <td className="num">{fmt(c.diferenciaNeta)}</td><td>{c.estadoCuantitativo}</td>
                  </tr>)}
                </Fragment> : <tr key={fila.codigoBarras} data-testid="fila-codigo-cierre">
                  <td className="mono">{fila.codigoBarras}</td><td>{fila.referencia}</td>
                  <td><b>{fila.descripcion}</b><span className="table-sub">{[fila.item, `Talla: ${fila.detalle1}`, `Color: ${fila.detalle2}`, fila.genero, fila.estilo, fila.subGrupo].filter((x) => x && !x.endsWith(': ')).join(' · ')}</span></td>
                  <td className="num">{fmt(fila.existencia)}</td><td className="num">{fmt(fila.contado)}</td>
                  <td className="num dif-neg">{fmt(fila.faltante)}</td><td className="num dif-pos">{fmt(fila.sobrante)}</td>
                  <td className="num">{fmt(fila.sobrantesConfirmados)}</td><td className="num">{fmt(fila.sobrantesPendientes)}</td>
                  <td>{fila.estadoCuantitativo}</td><td>{fila.estadoIdentificacion}</td><td>{fila.zonas || '—'}</td>
                </tr>)}
              </tbody>
            </table></div>}
          {totalPaginas > 1 && <div className="cz-paginacion">
            <button className="btn secondary small-btn" disabled={paginaActual <= 1} onClick={() => setPagina(paginaActual - 1)}>Anterior</button>
            <span>Página {paginaActual} de {totalPaginas}</span>
            <button className="btn secondary small-btn" disabled={paginaActual >= totalPaginas} onClick={() => setPagina(paginaActual + 1)}>Siguiente</button>
          </div>}
        </Card>

        {modalFinalizar && <div className="mobile-overlay" data-testid="modal-finalizar" style={{ display: 'grid', placeItems: 'center', zIndex: 30 }}>
          <Card style={{ maxWidth: 520, width: 'calc(100vw - 32px)' }}>
            <h3>Confirmar cierre definitivo</h3>
            <p className="muted">El informe final quedará registrado y se finalizará <b>{datos.inventario.nombre}</b>. No se podrán registrar nuevas lecturas, modificar lecturas existentes, editar identificaciones ni cambiar confirmaciones de sobrantes.</p>
            {extra.requiereConfirmacionNovedades && <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, margin: '12px 0' }}>
              <input type="checkbox" checked={confirmarPendientes} onChange={(e) => setConfirmarPendientes(e.target.checked)} style={{ width: 'auto' }} />
              <span>Confirmo expresamente cerrar con novedades pendientes ({pen.naSinIdentificar} N/A sin identificar, {pen.sobrantesPendientes} sobrantes pendientes, {pen.zonasPendientes} zonas pendientes), conservándolas en el informe final.</span>
            </label>}
            <div className="action-row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn secondary" onClick={cerrarModal}>Cancelar</button>
              <button className="btn primary" data-testid="confirmar-finalizar" disabled={!puedeFinalizar || finalizando || (extra.requiereConfirmacionNovedades && !confirmarPendientes)} onClick={finalizar}>{finalizando ? <span className="spinner"/> : <ShieldCheck size={16}/>} Finalizar inventario</button>
            </div>
          </Card>
        </div>}
      </>}
  </div>;
}

export default CierreInventario;
