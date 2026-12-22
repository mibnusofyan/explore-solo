const { defineConfig } = require('cypress')
const fs = require('node:fs')
const path = require('node:path')

module.exports = defineConfig({
  viewportWidth: 1280,
  viewportHeight: 850,
  screenshotsFolder: 'cypress/hasil/screenshots',
  e2e: {
    baseUrl: 'http://127.0.0.1:4187',
    setupNodeEvents(on, config) {
      const output = path.dirname(config.screenshotsFolder)
      on('after:run', (result) => {
        fs.mkdirSync(output, { recursive: true })
        fs.writeFileSync(path.join(output, 'run.json'), JSON.stringify({
          baseUrl: config.baseUrl,
          started: result.startedTestsAt,
          duration: result.totalDuration,
          browser: result.browserName,
          browserVersion: result.browserVersion,
          cypress: result.cypressVersion,
          runs: result.runs.map(({ spec, stats, tests }) => ({
            spec: spec.relative, stats, tests: tests.map(({ title, state, duration, displayError }) =>
              ({ title: title.at(-1), state, duration, displayError })),
          })),
        }, null, 2))
      })
    },
  },
})
