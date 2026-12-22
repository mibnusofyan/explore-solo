// Mocha sudah menilai seluruh assertion ketika afterEach mulai berjalan.
afterEach(function () {
  const { title, state } = this.currentTest
  cy.document({ log: false }).then((doc) => {
    const banner = doc.createElement('div')
    banner.textContent = state.toUpperCase() + '  |  ' + title
    Object.assign(banner.style, {
      position: 'fixed', bottom: '0', left: '0', right: '0', zIndex: '2147483647',
      background: state === 'passed' ? '#065f46' : '#991b1b',
      color: 'white', padding: '14px', font: 'bold 20px Arial',
    })
    doc.body.appendChild(banner)
  })
  cy.screenshot(title.split(' ')[0], { capture: 'runner' })
})
