describe('Front end Explore Solo', () => {
  it('FE01 Katalog menampilkan kartu destinasi', () => {
    cy.visit('/')
    cy.get('nav[aria-label="Kategori"]').should('be.visible')
    cy.get('a[href^="/destinasi/"] h3').first()
      .should('be.visible').and('not.have.text', '')
    cy.contains('button', 'Tampilkan peta').should('be.visible')
  })

  it('FE02 Kartu membuka detail destinasi yang dipilih', () => {
    cy.visit('/')
    cy.get('a[href^="/destinasi/"]').first().then(($card) => {
      const name = $card.find('h3').text()
      const path = $card.attr('href')
      cy.wrap($card).find('h3').click()
      cy.location('pathname').should('eq', path)
      cy.contains('h1', name).should('be.visible')
    })
  })

  it('FE03 Filter harga gratis diterapkan', () => {
    cy.visit('/')
    cy.contains('button', 'Filter').click()
    cy.contains('button', 'Gratis').click()
    cy.contains('button', 'Terapkan').click()
    cy.location('search').should('include', 'max=0')
    cy.get('a[href^="/destinasi/"]').should('have.length.greaterThan', 0)
      .each(($card) => expect($card.text()).to.match(/Gratis|Rp\s*0/i))
  })

  it('FE04 Pencarian tanpa kecocokan menampilkan pesan kosong', () => {
    cy.visit('/?q=destinasi-ujicoba-xyz987')
    cy.contains('Destinasi tidak ditemukan').should('be.visible')
    cy.contains('button', 'Hapus semua filter').should('be.visible')
    cy.get('a[href^="/destinasi/"]').should('not.exist')
  })

  it('FE05 Form masuk menolak isian kosong', () => {
    cy.visit('/masuk')
    cy.contains('button', 'Lanjutkan').click()
    cy.contains('Email dan password wajib diisi.').should('be.visible')
    cy.location('pathname').should('eq', '/masuk')
  })
})
