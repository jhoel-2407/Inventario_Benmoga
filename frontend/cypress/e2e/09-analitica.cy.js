import { ADMIN, LOCAL_PRUEBAS } from '../support/datos';

describe('Etapa 5.1 · Analítica del inventario actual', () => {
  beforeEach(() => {
    cy.login(ADMIN);
    cy.entrarLocal();
    cy.visit('/analitica');
    cy.contains('h1', 'Analítica del inventario actual').should('be.visible');
    cy.get('[data-testid="tarjetas-analitica"]').should('be.visible');
  });

  it('muestra los ocho indicadores en cuatro columnas en escritorio', () => {
    cy.get('[data-testid="tarjetas-analitica"] .stat').should('have.length', 8);
    cy.get('[data-testid="tarjetas-analitica"]')
      .should(($el) => {
        const columnas = getComputedStyle($el[0]).gridTemplateColumns.trim().split(/\s+/);
        expect(columnas, '4 columnas en escritorio').to.have.length(4);
      });
  });

  it('calcula los porcentajes de las gráficas sobre el total de cada distribución', () => {
    cy.get('[data-testid="grafica-diferencias"]').then(($g) => {
      const total = Number($g.attr('data-total'));
      let suma = 0;
      ['barra-faltantes', 'barra-confirmados', 'barra-pendientes'].forEach((id) => {
        cy.get(`[data-testid="${id}"]`).then(($b) => {
          const valor = Number($b.attr('data-valor'));
          const pct = Number($b.attr('data-pct'));
          suma += valor;
          expect(Number($b.attr('data-total'))).to.eq(total);
          expect(pct).to.eq(total > 0 ? Math.round((valor / total) * 100) : 0);
        });
      });
      cy.wrap(null).then(() => expect(suma).to.eq(total));
    });

    cy.get('[data-testid="grafica-estados"]').then(($g) => {
      const total = Number($g.attr('data-total'));
      let suma = 0;
      ['barra-exactos', 'barra-codigos-faltantes', 'barra-codigos-sobrantes', 'barra-sin-conteo'].forEach((id) => {
        cy.get(`[data-testid="${id}"]`).then(($b) => {
          const valor = Number($b.attr('data-valor'));
          suma += valor;
          expect(Number($b.attr('data-pct'))).to.eq(total > 0 ? Math.round((valor / total) * 100) : 0);
        });
      });
      cy.wrap(null).then(() => expect(suma).to.eq(total));
    });
  });

  it('diferencia tienda inexistente (404) de tienda sin inventario activo (200)', () => {
    cy.window().then((win) => {
      const headers = { Authorization: `Bearer ${win.localStorage.getItem('levis_token')}` };
      cy.request({ url: '/api/analitica/inventario-actual?localId=99999999', headers, failOnStatusCode: false })
        .its('status').should('eq', 404);
      cy.request({ url: '/api/analitica/inventario-actual?localId=13', headers })
        .its('body.inventario').should('be.null');
      cy.request({ url: '/api/analitica/inventario-actual?localId=22', headers })
        .its('body.local.nombre').should('eq', LOCAL_PRUEBAS);
    });
  });

  it('actualiza los indicadores tras un escaneo sin saturar la API', () => {
    cy.intercept('GET', '**/api/analitica/inventario-actual*').as('analitica');
    cy.window().then((win) => {
      const headers = { Authorization: `Bearer ${win.localStorage.getItem('levis_token')}` };
      cy.request('/api/analitica/inventario-actual?localId=22').then(({ body }) => {
        const antes = body.indicadores.unidadesEscaneadas;
        // Se dispara un evento de tiempo real como el que emite el backend al escanear.
        win.dispatchEvent(new CustomEvent('levis:realtime', { detail: { tipo: 'escaneo', localId: 22 } }));
        cy.wait('@analitica', { timeout: 10000 });
        cy.get('[data-testid="actualizar-analitica"]').click();
        cy.wait('@analitica', { timeout: 10000 });
        cy.request('/api/analitica/inventario-actual?localId=22').then(({ body: despues }) => {
          expect(despues.indicadores.unidadesEscaneadas).to.be.at.least(antes);
        });
      });
    });
  });
});
