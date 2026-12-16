import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('C:/Users/Hello/AppData/Roaming/Anime Slideshow Factory/asf.sqlite')
const row = db.prepare(`SELECT value_json FROM settings WHERE key = 'app'`).get()
const settings = JSON.parse(row.value_json)
settings.museLoggedInText = settings.museLoggedInText || 'Connected'
settings.museLoggedOutText = settings.museLoggedOutText || 'Log in or create an account'
db.prepare(`UPDATE settings SET value_json = ?, updated_at = ? WHERE key = 'app'`).run(
  JSON.stringify(settings),
  new Date().toISOString(),
)
console.log({
  museLoggedInText: settings.museLoggedInText,
  museLoggedOutText: settings.museLoggedOutText,
})
