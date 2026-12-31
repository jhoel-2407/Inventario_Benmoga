import { ADMIN, EMPLEADO1, CODIGOS, REFERENCIAS } from '../support/datos';

describe('Etapa 6.1 · Cierre de inventario e informe de diferencias', () => {
  beforeEach(() => {
    cy.login(ADMIN);
    cy.entrarLocal();
  });

  it('Preparar cierre aparece en el comparativo y abre la vista sin cerrar el inventario', () => {
    cy.visit('/comparativo');
    cy.contains('h1', 'Comparativo consolidado').should('be.visible');
    cy.get('[data-testid="preparar-cierre"]').should('be.visible').click();
    cy.contains('h1', 'Preparar cierre de inventario').should('be.visible');
    cy.get('[data-testid="cierre-resumen"] .stat').should('have.length', 12);
    cy.contains('Verificaciones previas al cierre').should('be.visible');
    cy.get('[data-testid="cierre-resumen"]').should(($el) => {
      const columnas = getComputedStyle($el[0]).gridTemplateColumns.trim().split(/\s+/);
      expect(columnas, '4 columnas en escritorio').to.have.length(4);
    });
    cy.window().then((win) => {
      const headers = { Authorization: `Bearer ${win.localStorage.getItem('levis_token')}` };
      cy.request('/api/inventarios?localId=22').then(({ body }) => {
        expect(body.inventarios.some((i) => i.estado === 'ACTIVO')).to.eq(true);
      });
      expect(headers).to.exist;
    });
  });

  it('filtros, búsqueda por código desde referencia, vistas y regreso al comparativo', () => {
    cy.visit('/cierre');
    cy.contains('h1', 'Preparar cierre de inventario').should('be.visible');

    // En la vista por referencia, «Diferencias mixtas» sí está disponible y
    // búsqueda por un código individual encuentra su referencia.
    cy.get('[data-testid="filtro-mixtas"]').should('be.visible').click();
    cy.contains('R-103').should('be.visible');
    cy.get('[data-testid="filtro-todos"]').click();
    cy.get('[data-testid="buscar-cierre"]').type(CODIGOS.camisaS);
    cy.contains('R-101').should('be.visible');
    cy.contains('R-103').should('not.exist');
    cy.get('[data-testid="buscar-cierre"]').clear().type(CODIGOS.jeanM);
    cy.contains('R-102').should('be.visible');
    // Código exacto (sin diferencias) también se encuentra desde la vista por
    // referencia, porque la búsqueda incluye todos los códigos de la referencia.
    cy.get('[data-testid="buscar-cierre"]').clear().type(CODIGOS.jeanS);
    cy.contains('R-102').should('be.visible');
    // La referencia coincidente se abre automáticamente al buscar su código.
    cy.contains('td', CODIGOS.jeanS).should('be.visible');
    cy.get('[data-testid="buscar-cierre"]').clear();

    // En la vista por código no se ofrece «Diferencias mixtas».
    cy.get('[data-testid="vista-codigo"]').click();
    cy.get('[data-testid="filtro-mixtas"]').should('not.exist');
    cy.contains('aplica únicamente a la vista por referencia').should('be.visible');
    cy.get('[data-testid="filtro-faltante"]').click();
    cy.get('[data-testid="filtro-sobrante"]').click();
    cy.get('[data-testid="filtro-todos"]').click();
    cy.get('[data-testid="buscar-cierre"]').type(CODIGOS.camisaS);
    cy.contains('td', CODIGOS.camisaS).should('be.visible');
    cy.get('[data-testid="ordenar-cierre"]').select('sobrantes');
    cy.contains('button', 'Volver al comparativo').click();
    cy.contains('h1', 'Comparativo consolidado').should('be.visible');
  });

  it('con sesiones activas el botón Finalizar inventario está deshabilitado y el backend rechaza el cierre', () => {
    cy.visit('/cierre');
    cy.contains('Existen sesiones de conteo activas').should('be.visible');
    cy.get('[data-testid="finalizar-inventario"]').should('be.disabled');
    cy.get('[data-testid="modal-finalizar"]').should('not.exist');
    cy.window().then((win) => {
      const headers = { Authorization: `Bearer ${win.localStorage.getItem('levis_token')}` };
      cy.request({ url: '/api/cierre/vista-previa?localId=22', headers }).then(({ body }) => {
        expect(body.puedeFinalizar).to.eq(false);
        expect(body.zonas.sesionesActivas).to.be.greaterThan(0);
        cy.request({
          url: '/api/cierre/finalizar',
          method: 'POST',
          headers,
          failOnStatusCode: false,
          body: { inventarioId: body.inventario.id, localId: 22, confirmarNovedadesPendientes: true },
        }).its('status').should('eq', 409);
      });
    });
  });

  it('los eventos en tiempo real refrescan la vista previa sin perder actualizaciones', () => {
    cy.intercept('GET', '/api/cierre/vista-previa?localId=22').as('previa');
    cy.visit('/cierre');
    cy.wait('@previa');
    // Ráfaga de eventos: el debounce con espera máxima garantiza una nueva
    // consulta aunque los eventos lleguen de forma continua.
    cy.window().then((win) => {
      for (let i = 0; i < 6; i++) {
        win.dispatchEvent(new CustomEvent('levis:realtime', { detail: { tipo: 'escaneo', localId: 22 } }));
      }
    });
    cy.wait('@previa', { timeout: 6000 });
    cy.contains('Verificaciones previas al cierre').should('be.visible');
  });

  it('los totales por referencia incluyen códigos exactos y los atributos están completos', () => {
    cy.request('/api/cierre/vista-previa?localId=22').then(({ body }) => {
      const ref = body.porReferencia.find((r) => r.referencia === REFERENCIAS.jean);
      expect(ref.codigos).to.eq(2, 'suma los dos códigos de la referencia');
      expect(ref.codigosAfectados).to.eq(1);
      expect(ref.existencia).to.eq(7);
      expect(ref.contado).to.eq(3);
      expect(ref.faltantes).to.eq(4);
      const exacto = body.porCodigo.find((c) => c.codigoBarras === CODIGOS.jeanS);
      expect(exacto.faltante).to.eq(0);
      expect(exacto.sobrante).to.eq(0);
      for (const k of ['item', 'detalle1', 'detalle2', 'genero', 'estilo', 'subGrupo']) {
        expect(exacto[k], `atributo ${k}`).to.not.be.undefined;
      }
    });
  });

  it('un empleado no puede abrir la vista ni consultar el endpoint', () => {
    cy.login(EMPLEADO1);
    cy.entrarLocal();
    cy.visit('/cierre');
    cy.location('pathname').should('eq', '/conteo');
    cy.window().then((win) => {
      const headers = { Authorization: `Bearer ${win.localStorage.getItem('levis_token')}` };
      cy.request({ url: '/api/cierre/vista-previa?localId=22', headers, failOnStatusCode: false })
        .its('status').should('eq', 403);
      cy.request({ url: '/api/cierre/finalizar', method: 'POST', headers, failOnStatusCode: false, body: { inventarioId: 224, localId: 22 } })
        .its('status').should('eq', 403);
    });
  });
});
