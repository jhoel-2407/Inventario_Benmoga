import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Activity, ArrowDownToLine, Barcode, Boxes, ChevronDown, ChevronRight, ClipboardList, FileSpreadsheet, PackageSearch, RefreshCw, Warehouse } from 'lucide-react';
import { api } from '../lib/api.js';
import { colorForUser } from '../lib/avatar.js';
import Notice from '../components/Notice.jsx';
import Card from '../components/Card.jsx';
import Stat from '../components/Stat.jsx';
import Empty from '../components/Empty.jsx';
import Modal from '../components/Modal.jsx';
import ReferenciaCodigos from '../components/ReferenciaCodigos.jsx';

function Comparativo({ local }) {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [filtro, setFiltro] = useState('TODOS');
  const [q, setQ] = useState('');
  const [orden, setOrden] = useState('diferencia');
  const [pagina, setPagina] = useState(1);
  const [descargando, setDescargando] = useState(false);
  const [vista, setVista] = useState('REFERENCIA'); // BARRAS | REFERENCIA
  const [refAbierta, setRefAbierta] = useState(null);
  const POR_PAGINA = 50;
  const load = useCallback(async () => {
    try { 
      const d = await api(`/api/inventarios/comparativo${local?.id ? `?localId=${local.id}` : ''}`); 
      setData(d); 
      setError(''); 
      // clasificaciones del inventario
      if (d?.inventario?.id) {
        try {
          const cl = await api(`/api/escaneos/clasificaciones?inventarioId=${d.inventario.id}`);
          const map = {};
          for (const c of (cl.clasificaciones || [])) {
            if (!map[c.codigoBarras]) map[c.codigoBarras] = { sobrantePropio: 0, trocado: 0, otra: 0, total: 0 };
            if (c.clasificacion === 'SOBRANTE_PROPIO') map[c.codigoBarras].sobrantePropio += c.cantidad;
            else if (c.clasificacion === 'TROCADO') map[c.codigoBarras].trocado += c.cantidad;
            else if (c.clasificacion === 'OTRA_OBSERVACION') map[c.codigoBarras].otra += c.cantidad;
            map[c.codigoBarras].total += c.cantidad;
          }
          setClasificacionesMap(map);
        } catch { /* silencioso */ }
      }
    }
    catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [local?.id]);
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [load]);


  useEffect(() => {
    let t = null;
    const handler = (e) => { const ev = e.detail; if (!ev || !['escaneo', 'sesion', 'zona_finalizada', 'escaneo_eliminado', 'identificacion_codigo', 'clasificacion_codigo'].includes(ev.tipo)) return; if (t) clearTimeout(t); t = setTimeout(load, 500); };
    window.addEventListener('levis:realtime', handler);
    return () => { window.removeEventListener('levis:realtime', handler); if (t) clearTimeout(t); };
  }, [load]);
  useEffect(() => { setPagina(1); }, [filtro, q, orden]);
  const productos = data?.productos || [];
  const productosPorRef = data?.productosPorReferencia || [];
  const resumen = data?.resumen;
  const resumenPorRef = data?.resumenPorReferencia;
  const inventario = data?.inventario;
  const [lecturasModal, setLecturasModal] = useState(null); // código seleccionado
  const [lecturasDetalle, setLecturasDetalle] = useState([]);
  const [totalLecturasCodigo, setTotalLecturasCodigo] = useState(0);
  const [paginaLecturas, setPaginaLecturas] = useState(1);
  const [cargandoLecturas, setCargandoLecturas] = useState(false);
  const [errorLecturas, setErrorLecturas] = useState('');
  const [eliminandoId, setEliminandoId] = useState(null);
  const [clasificacionesMap, setClasificacionesMap] = useState({});
  const [clasifModal, setClasifModal] = useState(null); // codigo seleccionado
  const [clasificaciones, setClasificaciones] = useState([]);
  const [cargandoClasif, setCargandoClasif] = useState(false);
  const [errorClasif, setErrorClasif] = useState('');
  const [nuevaClasif, setNuevaClasif] = useState({ clasificacion: 'SOBRANTE_PROPIO', cantidad: 1, observacion: '' });
  const [editandoClasifId, setEditandoClasifId] = useState(null);
  const [guardandoClasif, setGuardandoClasif] = useState(false);
  const [identModal, setIdentModal] = useState(null); // codigo desconocido seleccionado
  const [identAttrs, setIdentAttrs] = useState({ referencia: '', descripcion: '', item: '', genero: '', estilo: '', detalle1: '', detalle2: '', subGrupo: '' });
  const [identBusqueda, setIdentBusqueda] = useState('');
  const [identFuente, setIdentFuente] = useState('');
  const [guardandoIdent, setGuardandoIdent] = useState(false);
  const [errorIdent, setErrorIdent] = useState('');

  const abrirIdentificar = useCallback((codigo) => {
    setIdentModal(codigo);
    setErrorIdent('');
    const prod = (productos || []).find((p) => p.codigoBarras === codigo);
    const id = prod?.identificacion;
    if (id) {
      setIdentAttrs({
        referencia: id.referencia || '',
        descripcion: id.descripcion || '',
        item: id.item || '',
        genero: id.genero || '',
        estilo: id.estilo || '',
        detalle1: id.detalle1 || '',
        detalle2: id.detalle2 || '',
        subGrupo: id.subGrupo || '',
      });
      setIdentFuente(id.codigoFuente || '');
    } else {
      setIdentAttrs({ referencia: '', descripcion: '', item: '', genero: '', estilo: '', detalle1: '', detalle2: '', subGrupo: '' });
      setIdentFuente('');
    }
    setIdentBusqueda('');
  }, [productos]);

  const cerrarIdentificar = useCallback(() => {
    setIdentModal(null);
    setErrorIdent('');
  }, []);

  const copiarDe = useCallback((p) => {
    setIdentAttrs({
      referencia: p.referencia || '',
      descripcion: p.descripcion || '',
      item: p.item || '',
      genero: p.genero || '',
      estilo: p.estilo || '',
      detalle1: p.detalle1 || '',
      detalle2: p.detalle2 || '',
      subGrupo: p.subGrupo || '',
    });
    setIdentFuente(p.codigoBarras);
  }, []);

  const guardarIdentificacion = useCallback(async () => {
    if (!inventario?.id || !identModal) return;
    setGuardandoIdent(true);
    setErrorIdent('');
    try {
      await api('/api/escaneos/identificar', {
        method: 'POST',
        body: JSON.stringify({
          inventarioId: inventario.id,
          codigoBarras: identModal,
          codigoFuente: identFuente || null,
          modalidad: identFuente ? 'copia' : 'manual',
          ...identAttrs,
        }),
      });
      await load();
      cerrarIdentificar();
    } catch (e) { setErrorIdent(e.message); }
    finally { setGuardandoIdent(false); }
  }, [inventario?.id, identModal, identFuente, identAttrs, load, cerrarIdentificar]);

  const resultadosBusquedaIdent = useMemo(() => {
    const t = identBusqueda.trim().toLowerCase();
    if (!t) return [];
    return (productos || []).filter((p) =>
      (p.codigoBarras || '').toLowerCase().includes(t) ||
      (p.referencia || '').toLowerCase().includes(t) ||
      (p.descripcion || '').toLowerCase().includes(t) ||
      (p.item || '').toLowerCase().includes(t) ||
      (p.estilo || '').toLowerCase().includes(t)
    ).slice(0, 20);
  }, [productos, identBusqueda]);

  const cargarLecturasCodigo = useCallback(async (codigo, pg = 1) => {
    if (!inventario?.id || !codigo) return;
    setCargandoLecturas(true);
    setErrorLecturas('');
    try {
      const d = await api(`/api/escaneos/codigo?inventarioId=${inventario.id}&codigoBarras=${encodeURIComponent(codigo)}&page=${pg}&pageSize=50`);
      setLecturasDetalle(d.items || []);
      setTotalLecturasCodigo(d.total || 0);
      setPaginaLecturas(d.page || pg);
    } catch (e) { setErrorLecturas(e.message); }
    finally { setCargandoLecturas(false); }
  }, [inventario?.id]);

  const verLecturas = useCallback((codigo) => {
    setLecturasModal(codigo);
    setPaginaLecturas(1);
    cargarLecturasCodigo(codigo, 1);
  }, [cargarLecturasCodigo]);

  const cerrarLecturas = useCallback(() => {
    setLecturasModal(null);
    setLecturasDetalle([]);
    setTotalLecturasCodigo(0);
    setErrorLecturas('');
  }, []);

  const eliminarLecturaComparativo = useCallback(async (item) => {
    if (eliminandoId) return;
    if (!window.confirm(`¿Eliminar definitivamente esta lectura?\\n\\nCódigo: ${item.codigoBarras}\\nEmpleado: ${item.usuarioNombre || ''}\\nZona: ${item.zonaNombre || ''}\\nFecha: ${item.leidoEn ? new Date(item.leidoEn).toLocaleString('es-CO') : ''}`)) return;
    setEliminandoId(item.id);
    try {
      await api(`/api/escaneos/${item.id}`, { method: 'DELETE' });
      await cargarLecturasCodigo(lecturasModal, paginaLecturas);
      await load();
    } catch (e) { setErrorLecturas(e.message); }
    finally { setEliminandoId(null); }
  }, [lecturasModal, paginaLecturas, cargarLecturasCodigo, load, eliminandoId]);

  const abrirClasificar = useCallback((codigo, disponible) => {
    setClasifModal(codigo);
    const prod = (productos || []).find((p) => p.codigoBarras === codigo);
    const esDesc = !!prod?.esDesconocido;
    const opciones = esDesc ? ['SOBRANTE_PROPIO', 'TROCADO', 'OTRA_OBSERVACION'] : ['SOBRANTE_PROPIO', 'OTRA_OBSERVACION'];
    setNuevaClasif({ clasificacion: opciones[0], cantidad: 1, observacion: '' });
    setEditandoClasifId(null);
    setErrorClasif('');
    setCargandoClasif(true);
    api(`/api/escaneos/clasificaciones?inventarioId=${inventario.id}&codigoBarras=${encodeURIComponent(codigo)}`)
      .then((d) => setClasificaciones(d.clasificaciones || []))
      .catch((e) => setErrorClasif(e.message))
      .finally(() => setCargandoClasif(false));
  }, [inventario?.id, productos]);

  const cerrarClasificar = useCallback(() => {
    setClasifModal(null);
    setClasificaciones([]);
    setErrorClasif('');
  }, []);

  const guardarClasificacion = useCallback(async () => {
    if (!inventario?.id || !clasifModal) return;
    setGuardandoClasif(true);
    setErrorClasif('');
    try {
      await api('/api/escaneos/clasificar', {
        method: 'POST',
        body: JSON.stringify({
          inventarioId: inventario.id,
          codigoBarras: clasifModal,
          clasificacion: nuevaClasif.clasificacion,
          cantidad: Number(nuevaClasif.cantidad),
          observacion: nuevaClasif.observacion,
          id: editandoClasifId || undefined,
        }),
      });
      // refrescar clasificaciones
      const d = await api(`/api/escaneos/clasificaciones?inventarioId=${inventario.id}&codigoBarras=${encodeURIComponent(clasifModal)}`);
      setClasificaciones(d.clasificaciones || []);
      setNuevaClasif({ clasificacion: 'SOBRANTE_PROPIO', cantidad: 1, observacion: '' });
      await load();
      setEditandoClasifId(null);
      setNuevaClasif({ clasificacion: 'SOBRANTE_PROPIO', cantidad: 1, observacion: '' });
    } catch (e) { setErrorClasif(e.message); }
    finally { setGuardandoClasif(false); }
  }, [inventario?.id, clasifModal, nuevaClasif, load, editandoClasifId]);

  const eliminarClasificacion = useCallback(async (id) => {
    if (!window.confirm('¿Retirar esta clasificación?')) return;
    try {
      await api(`/api/escaneos/clasificacion/${id}`, { method: 'DELETE' });
      if (editandoClasifId === id) {
        setEditandoClasifId(null);
        setNuevaClasif({ clasificacion: 'SOBRANTE_PROPIO', cantidad: 1, observacion: '' });
      }
      const d = await api(`/api/escaneos/clasificaciones?inventarioId=${inventario.id}&codigoBarras=${encodeURIComponent(clasifModal)}`);
      setClasificaciones(d.clasificaciones || []);
      await load();
    } catch (e) { setErrorClasif(e.message); }
  }, [inventario?.id, clasifModal, load, editandoClasifId]);

  const manejaTallas = useMemo(() => (data?.productos || []).some((p) => p.detalle1 || p.detalle2), [data]);
  const visibles = useMemo(() => {
    const texto = q.trim().toLowerCase();
    const base = vista === 'REFERENCIA' ? productosPorRef : productos;
    let arr = base;
    if (filtro === 'SIN STOCK') arr = arr.filter((p) => (Number(p.existencia) || 0) === 0);
    else if (filtro === 'TODOS') arr = arr.filter((p) => (Number(p.existencia) || 0) > 0);
    else if (filtro === 'OK') arr = arr.filter((p) => p.estado === 'OK' && (Number(p.existencia) || 0) > 0 && (Number(p.contado) || 0) > 0);
    else if (filtro === 'FALTANTE') arr = arr.filter((p) => p.estado === 'FALTANTE' || p.estado === 'DIFERENCIAS MIXTAS');
  else if (filtro === 'SOBRANTE') arr = arr.filter((p) => p.estado === 'SOBRANTE' || p.estado === 'DIFERENCIAS MIXTAS');
  else if (filtro === 'DIFERENCIAS MIXTAS') arr = arr.filter((p) => p.estado === 'DIFERENCIAS MIXTAS');
  else if (filtro === 'SIN IDENTIFICAR') arr = arr.filter((p) => p.esDesconocido && !p.identificado);
  else if (filtro === 'IDENTIFICADO') arr = arr.filter((p) => p.identificado);
  else arr = arr.filter((p) => p.estado === filtro);
    if (texto) {
      arr = arr.filter((p) => {
        const ref = p.referencia || p.estilo || '';
        return ref.toLowerCase().includes(texto) ||
               p.codigoBarras?.includes(texto) ||
               `${p.item || ''} ${p.descripcion || ''} ${p.estilo || ''} ${ref}`.toLowerCase().includes(texto);
      });
    }
    return [...arr].sort((a, b) => {
      if (vista === 'REFERENCIA') {
        return (orden === 'contado' ? b.contado - a.contado : a.diferencia - b.diferencia) || (a.referencia || '').localeCompare(b.referencia || '');
      }
      return (orden === 'codigo' ? (a.codigoBarras || '').localeCompare(b.codigoBarras || '') : orden === 'contado' ? b.contado - a.contado : a.diferencia - b.diferencia) || (a.codigoBarras || '').localeCompare(b.codigoBarras || '');
    });
  }, [productos, productosPorRef, filtro, q, orden, vista]);
  const totalPaginas = Math.max(1, Math.ceil(visibles.length / POR_PAGINA));
  const paginaActual = Math.min(pagina, totalPaginas);
  const filas = visibles.slice((paginaActual - 1) * POR_PAGINA, paginaActual * POR_PAGINA);
  async function descargar() {
    if (!inventario?.id) return;
    setDescargando(true);
    try {
      const blob = await api(`/api/inventarios/${inventario.id}/reporte.xlsx`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `comparativo-${inventario.id}.xlsx`; a.click(); URL.revokeObjectURL(url);
    } catch (e) { setError(e.message); } finally { setDescargando(false); }
  }
  const resVista = vista === 'REFERENCIA' ? (resumenPorRef || resumen) : resumen;
  const conStock = (vista === 'REFERENCIA' ? productosPorRef : productos).filter((p) => (Number(p.existencia) || 0) > 0);
  const sinStockCount = (vista === 'REFERENCIA' ? productosPorRef : productos).filter((p) => (Number(p.existencia) || 0) === 0).length;
  const exactosEscaneados = conStock.filter((p) => p.estado === 'OK' && (Number(p.contado) || 0) > 0).length;
  const filtros = [
    { k: 'FALTANTE', label: 'Con faltantes', n: (resVista?.faltantes || 0) + (resVista?.mixtas || 0), cls: 'red' },
    { k: 'SOBRANTE', label: 'Con sobrantes', n: (resVista?.sobrantes || 0) + (resVista?.mixtas || 0), cls: 'amber' },
    { k: 'DIFERENCIAS MIXTAS', label: 'Mixtas', n: resVista?.mixtas || 0, cls: 'amber' },
    { k: 'SIN IDENTIFICAR', label: 'Sin identificar', n: (vista === 'REFERENCIA' ? productosPorRef : productos).filter((p) => p.esDesconocido && !p.identificado).length, cls: 'gray' },
    { k: 'IDENTIFICADO', label: 'Identificados', n: (vista === 'REFERENCIA' ? productosPorRef : productos).filter((p) => p.identificado).length, cls: 'green' },
    { k: 'OK', label: 'Exactos', n: exactosEscaneados, cls: 'green' },
    { k: 'SIN CONTEO', label: 'Sin conteo', n: resVista?.sinConteo || 0, cls: 'gray' },
    { k: 'SIN STOCK', label: 'Sin stock (0 en maestra)', n: sinStockCount, cls: 'gray' },
  ];
  return <div className="page-stack">
    <div className="page-heading">
      <div><p className="eyebrow">MAESTRA VS. CONTADO</p><h1>Comparativo consolidado</h1><p className="muted">Suma todas las lecturas de todos los usuarios y zonas (por unidad) y las compara con el archivo maestro. Reemplaza el trabajo de unir a mano el Excel de cada empleado.</p></div>
      <div className="heading-actions">
        <button className="btn secondary" onClick={load}><RefreshCw size={16}/> Actualizar</button>
        <button className="btn primary" data-testid="descargar-excel" onClick={descargar} disabled={descargando || !inventario}>{descargando ? <span className="spinner"/> : <ArrowDownToLine size={16}/>} Descargar Excel</button>
      </div>
    </div>
    {error && <Notice type="error" message={error} onClose={() => setError('')}/>}
    {local && <div className="selected-zone big-zone"><Warehouse size={18}/><span>Local: <b>{local.nombre}</b></span><span className={`pill ${inventario ? 'green' : 'gray'}`}>{inventario ? inventario.estado : 'SIN INVENTARIO'}</span></div>}
    {!inventario ? (loading ? <div className="loading-inline"><span className="spinner"/> Cargando comparativo…</div> : <Empty icon={FileSpreadsheet} title="No hay inventario activo" text="Importa y activa el archivo maestro del local desde la sección Inventarios."/>) : <>
      <div className="stats-grid">
        <Stat icon={Boxes} label="Productos en maestra" value={resumen?.productosMaestro?.toLocaleString('es-CO')} sub={`${(resumen?.productosConConteo || 0).toLocaleString('es-CO')} con conteo`}/>
        <Stat icon={Barcode} label="Unidades en maestra" value={resumen?.unidadesMaestro?.toLocaleString('es-CO')} sub="Existencia esperada"/>
        <Stat icon={Activity} label="Unidades contadas" value={resumen?.unidadesContadas?.toLocaleString('es-CO')} sub="Conteo físico total"/>
        <Stat icon={ClipboardList} label="Diferencia de unidades" value={(resumen ? resumen.unidadesContadas - resumen.unidadesMaestro : 0).toLocaleString('es-CO')} sub={`${(resumen?.sinConteo || 0).toLocaleString('es-CO')} productos sin conteo`}/>
      </div>
      <Card>
        <div className="card-heading"><div><h2>Resultado por producto</h2><p className="muted">Filtra por estado o busca un código y compara el conteo contra el maestro. Actualización en vivo.</p></div><span className="live-tag"><span className="status-dot"/> EN VIVO</span></div>
        <div className="filtros-barra">
          {filtros.map((f) => <button key={f.k} type="button" data-testid={`filtro-${f.k.toLowerCase().replace(' ', '-')}`} className={`filtro-chip ${f.cls} ${filtro === f.k ? 'activo' : ''}`} onClick={() => setFiltro(filtro === f.k ? 'TODOS' : f.k)}><b>{f.n.toLocaleString('es-CO')}</b><span>{f.label}</span></button>)}
          <button type="button" data-testid="filtro-todos" className={`filtro-chip neutral ${filtro === 'TODOS' ? 'activo' : ''}`} onClick={() => setFiltro('TODOS')}><b>{(resVista?.productosMaestro || 0).toLocaleString('es-CO')}</b><span>Todos</span></button>
        </div>
        <div className="tabla-tools">
          <div style={{display:'flex',gap:10,alignItems:'center'}}>
            <div className="search-box compact"><PackageSearch size={16}/><input data-testid="buscar-producto" value={q} onChange={(e) => setQ(e.target.value)} placeholder={vista === 'REFERENCIA' ? "Buscar por referencia, descripción o estilo…" : "Buscar por código, item, descripción o estilo…"}/><span className="search-count">{visibles.length.toLocaleString('es-CO')}</span></div>
            <div className="filtros-barra" style={{padding:0}}>
              <button type="button" data-testid="vista-barras" className={`filtro-chip neutral ${vista==='BARRAS'?'activo':''}`} onClick={()=>{ setVista('BARRAS'); setRefAbierta(null); }}><span>Por Código de Barras</span></button>
              <button type="button" data-testid="vista-referencia" className={`filtro-chip neutral ${vista==='REFERENCIA'?'activo':''}`} onClick={()=>{ setVista('REFERENCIA'); setRefAbierta(null); }}><span>Por Referencia</span></button>
            </div>
          </div>
          <label className="orden-select">Ordenar por<select value={orden} onChange={(e) => setOrden(e.target.value)}><option value="diferencia">Mayor faltante primero</option><option value="contado">Más contado primero</option>{vista==='BARRAS' && <option value="codigo">Código de barras</option>}</select></label>
        </div>
        {filas.length ? <>
          <div className="table-wrap"><table><thead>
            {vista==='BARRAS' ? <tr><th>Código</th><th>Producto</th><th className="num">Maestra</th><th className="num">Contado</th><th className="num">Diferencia</th><th>Estado</th><th>Acciones</th></tr> : <tr><th>Referencia</th><th>Descripción</th><th className="num">Maestra</th><th className="num">Contado</th><th className="num">Diferencia</th><th className="num">Faltantes</th><th className="num">Sobrantes</th><th>Estado</th></tr>}
          </thead><tbody>
            {vista==='BARRAS' ? filas.map((p) => <tr key={p.codigoBarras} data-testid="fila-producto">
              <td className="mono">{p.codigoBarras}</td>
              <td><b>{p.item || '—'}</b><span className="table-sub">{p.descripcion || 'Sin descripción'}{p.estilo ? ` · ${p.estilo}` : ''}{p.referencia ? ` · REF: ${p.referencia}` : ''}{clasificacionesMap[p.codigoBarras] ? ` · Clasificado: ${clasificacionesMap[p.codigoBarras].total} (S:${clasificacionesMap[p.codigoBarras].sobrantePropio} T:${clasificacionesMap[p.codigoBarras].trocado} O:${clasificacionesMap[p.codigoBarras].otra})` : ''}</span></td>
              <td className="num">{p.existencia.toLocaleString('es-CO')}</td>
              <td className="num">{p.contado.toLocaleString('es-CO')}</td>
              <td className={`num ${p.diferencia < 0 ? 'dif-neg' : p.diferencia > 0 ? 'dif-pos' : ''}`}>{p.diferencia > 0 ? `+${p.diferencia.toLocaleString('es-CO')}` : p.diferencia.toLocaleString('es-CO')}</td>
              <td><span className={`estado-badge ${(p.estado || '').toLowerCase().replace(' ', '-')}`}>{p.estado}</span></td>
              <td>{p.esDesconocido || p.identificado ? <button type="button" className="btn ghost small-btn" onClick={() => abrirIdentificar(p.codigoBarras)}>{p.identificado ? 'Editar' : 'Identificar'}</button> : null} <button type="button" className="btn ghost small-btn" onClick={() => verLecturas(p.codigoBarras)}>Ver lecturas</button> {(Math.max((Number(p.contado) || 0) - (Number(p.existencia) || 0), 0) > 0 || (clasificacionesMap[p.codigoBarras]?.total || 0) > 0) ? <button type="button" className="btn ghost small-btn" onClick={() => abrirClasificar(p.codigoBarras, Math.max((Number(p.contado) || 0) - (Number(p.existencia) || 0), 0))}>Clasificar</button> : null}</td>
            </tr>) : filas.map((p) => <Fragment key={p.referencia}>
              <tr data-testid="fila-referencia" style={{ cursor: 'pointer' }} onClick={() => setRefAbierta(refAbierta === p.referencia ? null : p.referencia)}>
              <td><b>{p.referencia || 'SIN REFERENCIA'}</b><span className="table-sub">{p.estilo ? `${p.estilo} · ` : ''}{p.productos} código(s) · {refAbierta === p.referencia ? 'Ocultar detalle' : 'Ver tallas y códigos'}</span></td>
              <td>{p.descripcion || 'Sin descripción'}</td>
              <td className="num">{p.existencia.toLocaleString('es-CO')}</td>
              <td className="num">{p.contado.toLocaleString('es-CO')}</td>
              <td className={`num ${p.diferencia < 0 ? 'dif-neg' : p.diferencia > 0 ? 'dif-pos' : ''}`}>{p.diferencia > 0 ? `+${p.diferencia.toLocaleString('es-CO')}` : p.diferencia.toLocaleString('es-CO')}</td>
              <td className="num">{(p.faltantes || 0).toLocaleString('es-CO')}</td>
              <td className="num">{(p.sobrantes || 0).toLocaleString('es-CO')}</td>
              <td><span className={`estado-badge ${(p.estado || '').toLowerCase().replace(' ', '-')}`}>{p.estado}</span></td>
              <td>{p.esDesconocido ? <button type="button" className="btn ghost small-btn" onClick={() => abrirIdentificar(p.codigoBarras || p.referencia)}>{p.identificado ? 'Editar' : 'Identificar'}</button> : (p.identificado ? <button type="button" className="btn ghost small-btn" onClick={() => abrirIdentificar(p.codigoBarras || p.referencia)}>Editar</button> : null)} <button type="button" className="btn ghost small-btn" onClick={() => verLecturas(p.codigoBarras || p.referencia)}>Ver lecturas</button></td>
              </tr>
              {refAbierta === p.referencia && <tr><td colSpan={9} style={{ background: '#fafbfc', padding: '12px 14px' }}>
                <ReferenciaCodigos productos={productos} referencia={p.referencia} manejaTallas={manejaTallas} onVerLecturas={verLecturas} onIdentificar={p.esDesconocido ? abrirIdentificar : null} onClasificar={abrirClasificar} clasificacionesMap={clasificacionesMap} />
                {(data?.zonasPorReferencia?.[p.referencia || 'SIN REFERENCIA'] || []).length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <div className="card-heading" style={{ marginBottom: 6 }}><div><h4 style={{ margin: 0 }}>Zonas donde se escaneó esta referencia</h4><p className="muted small">Cada botón abre el Control de zonas con esa zona seleccionada para ver sus lecturas.</p></div></div>
                    <div className="zona-chips">
                      {(data.zonasPorReferencia[p.referencia || 'SIN REFERENCIA'] || []).map((z) => (
                        <button key={z.zonaId} type="button" className="zona-chip" style={{ cursor: 'pointer', border: '1px solid var(--border, #e5e7eb)', background: '#fff', padding: '4px 10px', borderRadius: 8 }} onClick={() => navigate(`/control-zonas?zonaId=${z.zonaId}`)} title={`Ir al control de zona ${z.zona}`}>
                          Zona {z.zona} · {z.unidades.toLocaleString('es-CO')} u <span style={{ marginLeft: 4 }}>→</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </td></tr>}
            </Fragment>)}
          </tbody></table></div>
          <div className="paginador">
            <span>Página {paginaActual} de {totalPaginas} · {visibles.length.toLocaleString('es-CO')} {vista==='REFERENCIA' ? 'referencias' : 'productos'}</span>
            <div>
              <button className="btn ghost small-btn" disabled={paginaActual <= 1} onClick={() => setPagina(1)}>« Primera</button>
              <button className="btn ghost small-btn" disabled={paginaActual <= 1} onClick={() => setPagina(paginaActual - 1)}>Anterior</button>
              <button className="btn ghost small-btn" disabled={paginaActual >= totalPaginas} onClick={() => setPagina(paginaActual + 1)}>Siguiente</button>
              <button className="btn ghost small-btn" disabled={paginaActual >= totalPaginas} onClick={() => setPagina(totalPaginas)}>Última »</button>
            </div>
          </div>
        </> : <Empty icon={PackageSearch} title="Sin resultados" text={q || filtro !== 'TODOS' ? 'No hay productos que coincidan con el filtro o la búsqueda.' : 'Aún no hay productos en el archivo maestro.'}/>}
      </Card>
  </>}
{lecturasModal && (
      <Modal title={`Lecturas del código ${lecturasModal}`} subtitle="Lecturas individuales registradas en el inventario activo" onClose={cerrarLecturas}>
        {cargandoLecturas ? <p className="muted">Cargando lecturas…</p> : errorLecturas ? <Notice type="error" message={errorLecturas} onClose={() => setErrorLecturas('')} /> : lecturasDetalle.length === 0 ? (
          <p className="empty-inline">Sin lecturas registradas para este código.</p>
        ) : (
          <>
            <p className="muted small">Total: {totalLecturasCodigo} lectura(s). Página {paginaLecturas}.</p>
            <div className="table-wrap">
              <table>
                <thead><tr><th>N°</th><th>Código</th><th>Referencia</th><th>Descripción</th><th>Talla</th><th>Color</th><th>Género</th><th>Estilo</th><th>Subgrupo</th><th>Zona</th><th>Empleado</th><th>Fecha/Hora</th><th>Eliminar</th></tr></thead>
                <tbody>
                  {lecturasDetalle.map((it) => (
                    <tr key={it.id}>
                      <td>{it.posicion}</td>
                      <td className="mono">{it.codigoBarras}</td>
                      <td>{it.referencia || it.item || ''}</td>
                      <td>{it.descripcion || ''}</td>
                      <td>{it.talla || ''}</td>
                      <td>{it.color || ''}</td>
                      <td>{it.genero || ''}</td>
                      <td>{it.estilo || ''}</td>
                      <td>{it.subGrupo || ''}</td>
                      <td>{it.zonaNombre || `Zona ${it.zonaNumero}`}</td>
                      <td><span className="nombre-color" style={{ background: colorForUser({ nombre: it.usuarioNombre, color: it.usuarioColor }).bg, color: colorForUser({ nombre: it.usuarioNombre, color: it.usuarioColor }).fg }}>{it.usuarioNombre || '—'}</span></td>
                      <td>{it.leidoEn ? new Date(it.leidoEn).toLocaleString('es-CO') : ''}</td>
                      <td><button type="button" className="btn ghost small-btn" disabled={eliminandoId !== null} onClick={() => eliminarLecturaComparativo(it)}>{eliminandoId === it.id ? <span className="spinner"/> : 'Eliminar'}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {Math.ceil(totalLecturasCodigo / 50) > 1 && (
              <div className="cz-paginacion" style={{ marginTop: 10 }}>
                <button type="button" className="btn ghost small-btn" disabled={paginaLecturas <= 1} onClick={() => { const p = paginaLecturas - 1; setPaginaLecturas(p); cargarLecturasCodigo(lecturasModal, p); }}>Anterior</button>
                <span className="muted small">Página {paginaLecturas} de {Math.ceil(totalLecturasCodigo / 50)}</span>
                <button type="button" className="btn ghost small-btn" disabled={paginaLecturas >= Math.ceil(totalLecturasCodigo / 50)} onClick={() => { const p = paginaLecturas + 1; setPaginaLecturas(p); cargarLecturasCodigo(lecturasModal, p); }}>Siguiente</button>
              </div>
            )}
          </>
        )}
      </Modal>
    )}
  {identModal && (
    <Modal title={`Identificar código ${identModal}`} subtitle="Asigna atributos al código desconocido. Puedes copiarlos de un producto existente o ingresarlos manualmente." onClose={cerrarIdentificar}>
      {errorIdent && <Notice type="error" message={errorIdent} onClose={() => setErrorIdent('')} />}
      <div className="search-box" style={{ marginBottom: 10 }}>
        <PackageSearch size={16} />
        <input value={identBusqueda} onChange={(e) => setIdentBusqueda(e.target.value)} placeholder="Buscar referencia, código, descripción o estilo…" />
      </div>
      {identBusqueda.trim() && resultadosBusquedaIdent.length > 0 && (
        <div className="table-wrap" style={{ maxHeight: 180, overflowY: 'auto', marginBottom: 12 }}>
          <table>
            <thead><tr><th>Código</th><th>Referencia</th><th>Descripción</th><th>Talla/Color</th><th></th></tr></thead>
            <tbody>
              {resultadosBusquedaIdent.map((p) => (
                <tr key={p.codigoBarras}>
                  <td className="mono">{p.codigoBarras}</td>
                  <td>{p.referencia || '—'}</td>
                  <td>{p.descripcion || '—'}</td>
                  <td>{[p.detalle1, p.detalle2].filter(Boolean).join(' · ') || '—'}</td>
                  <td><button type="button" className="btn ghost small-btn" onClick={() => copiarDe(p)}>Copiar</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {identFuente && <p className="muted small" style={{ marginBottom: 8 }}>Fuente copiada: <b className="mono">{identFuente}</b> (puedes editar los campos)</p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
        {[
          { key: 'referencia', label: 'Referencia' },
          { key: 'descripcion', label: 'Descripción' },
          { key: 'item', label: 'Item' },
          { key: 'genero', label: 'Género' },
          { key: 'estilo', label: 'Estilo' },
          { key: 'detalle1', label: 'Talla / Detalle 1' },
          { key: 'detalle2', label: 'Color / Detalle 2' },
          { key: 'subGrupo', label: 'Subgrupo' },
        ].map((f) => (
          <label key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="muted small">{f.label}</span>
            <input value={identAttrs[f.key]} onChange={(e) => setIdentAttrs((prev) => ({ ...prev, [f.key]: e.target.value }))} />
          </label>
        ))}
      </div>
      <div className="action-row" style={{ marginTop: 14, justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="btn ghost" onClick={cerrarIdentificar}>Cancelar</button>
        <button type="button" className="btn primary" disabled={guardandoIdent} onClick={guardarIdentificacion}>
          {guardandoIdent ? <span className="spinner" /> : 'Guardar identificación'}
        </button>
      </div>
    </Modal>
  )}

  {clasifModal && (
    <Modal title={`Clasificar código ${clasifModal}`} subtitle="Registra la clasificación física de las unidades disponibles." onClose={cerrarClasificar}>
      {errorClasif && <Notice type="error" message={errorClasif} onClose={() => setErrorClasif('')} />}
      {cargandoClasif ? <p className="muted">Cargando…</p> : (
        <>
          {(() => {
            const prod = (productos || []).find((p) => p.codigoBarras === clasifModal) || (productosPorRef || []).find((p) => p.codigoBarras === clasifModal);
            const esDesconocido = !!prod?.esDesconocido;
            const disponibles = prod ? (esDesconocido ? (Number(prod.contado) || 0) : Math.max((Number(prod.contado) || 0) - (Number(prod.existencia) || 0), 0)) : 0;
            const clasificado = (clasificaciones || []).reduce((s, c) => s + (c.cantidad || 0), 0);
            const pendiente = Math.max(disponibles - clasificado, 0);
            const opciones = esDesconocido
              ? ['SOBRANTE_PROPIO', 'TROCADO', 'OTRA_OBSERVACION']
              : ['SOBRANTE_PROPIO', 'OTRA_OBSERVACION'];
            if (!opciones.includes(nuevaClasif.clasificacion)) opciones.push(nuevaClasif.clasificacion);
            return (
              <>
                <div className="muted small" style={{ marginBottom: 8 }}>
                  Código: <b className="mono">{clasifModal}</b> · Maestra: {prod?.existencia ?? 0} · Contado: {prod?.contado ?? 0} · Disponibles: {disponibles} · Clasificados: {clasificado} · Pendientes: {pendiente}
                    {Math.max(clasificado - disponibles, 0) > 0 && <span style={{ color: "#b91c1c", marginLeft: 8 }}>⚠ Exceso: {Math.max(clasificado - disponibles, 0)}</span>}
                </div>
                {clasificaciones.length > 0 && (
                  <div className="table-wrap" style={{ marginBottom: 12 }}>
                    <table>
                      <thead><tr><th>Clasificación</th><th>Cantidad</th><th>Observación</th><th>Usuario</th><th></th></tr></thead>
                      <tbody>
                        {clasificaciones.map((c) => (
                          <tr key={c.id}>
                            <td><b>{c.clasificacion === 'SOBRANTE_PROPIO' ? 'Sobrante propio' : c.clasificacion === 'TROCADO' ? 'Trocado' : 'Otra observación'}</b></td>
                            <td>{c.cantidad}</td>
                            <td>{c.observacion || '—'}</td>
                            <td>{c.usuario?.nombre || '—'}</td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <button type="button" className="btn ghost small-btn" onClick={() => { setEditandoClasifId(c.id); setNuevaClasif({ clasificacion: c.clasificacion, cantidad: c.cantidad, observacion: c.observacion || '' }); }}>Editar</button>
                              <button type="button" className="btn ghost small-btn" onClick={() => eliminarClasificacion(c.id)} style={{ marginLeft: 4 }}>Retirar</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="muted small">Clasificación</span>
                    <select value={nuevaClasif.clasificacion} onChange={(e) => setNuevaClasif((p) => ({ ...p, clasificacion: e.target.value }))}>
                      {opciones.map((o) => <option key={o} value={o}>{o === 'SOBRANTE_PROPIO' ? 'Sobrante propio' : o === 'TROCADO' ? 'Trocado' : 'Otra observación'}</option>)}
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="muted small">Cantidad</span>
                    <input type="number" min={1} value={nuevaClasif.cantidad} onChange={(e) => setNuevaClasif((p) => ({ ...p, cantidad: e.target.value }))} />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="muted small">Observación {nuevaClasif.clasificacion === 'OTRA_OBSERVACION' ? '(obligatoria)' : '(opcional)'}</span>
                    <input value={nuevaClasif.observacion} onChange={(e) => setNuevaClasif((p) => ({ ...p, observacion: e.target.value }))} />
                  </label>
                </div>
                <div className="action-row" style={{ marginTop: 14, justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="btn ghost" onClick={() => { if (editandoClasifId) { setEditandoClasifId(null); setNuevaClasif({ clasificacion: 'SOBRANTE_PROPIO', cantidad: 1, observacion: '' }); } else { cerrarClasificar(); } }}>Cancelar</button>
                  <button type="button" className="btn primary" disabled={guardandoClasif} onClick={guardarClasificacion}>
                    {guardandoClasif ? <span className="spinner" /> : (editandoClasifId ? 'Guardar cambios' : 'Guardar clasificación')}
                  </button>
                </div>
              </>
            );
          })()}
        </>
      )}
    </Modal>
  )}

  </div>;}

export default Comparativo;
