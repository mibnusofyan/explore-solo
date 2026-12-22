describe('Back end Explore Solo', () => {
  it('BE01 GET katalog mengembalikan hasil pencarian', () => {
    cy.request('/api/destinations?q=keraton').then(({ status, body }) => {
      expect(status).to.eq(200)
      expect(body.items).to.be.an('array').and.not.be.empty
      expect(body.items.map((d) => d.name).join(' ')).to.match(/keraton/i)
    })
  })

  it('BE02 GET detail menolak slug yang tidak ditemukan', () => {
    cy.request({ url: '/api/destinations/ujicoba-xyz987',
      failOnStatusCode: false }).then(({ status, body }) => {
      expect(status).to.eq(404)
      expect(body.message).to.include('Destinasi tidak tersedia')
    })
  })

  it('BE03 GET katalog menolak jumlah tamu negatif', () => {
    cy.request({ url: '/api/destinations?guests=-1',
      failOnStatusCode: false }).then(({ status, body }) => {
      expect(status).to.eq(422)
      expect(body.fields.guests).to.be.a('string').and.not.be.empty
    })
  })

  it('BE04 POST login membuka sesi wisatawan demo', () => {
    cy.request({ url: '/api/auth/csrf', log: false }).then(({ body }) => {
      cy.request({ method: 'POST', url: '/api/auth/login', log: false,
        headers: { 'X-CSRF-Token': body.csrfToken },
        body: { email: 'wisatawan@exploresolo.id', password: 'wisata123' },
      }).then(({ status, body }) => {
        expect(status, 'POST /api/auth/login').to.eq(200)
        expect(body.user.role).to.eq('wisatawan')
      })
    })
    cy.request('/api/auth/me').its('body.user.email')
      .should('eq', 'wisatawan@exploresolo.id')
  })

  it('BE05 GET reservasi menolak sesi tamu', () => {
    cy.request({ url: '/api/reservations',
      failOnStatusCode: false }).then(({ status, body }) => {
      expect(status).to.eq(401)
      expect(body.message).to.eq('Silakan masuk terlebih dahulu.')
    })
  })
})
