/** Browser entry for the Web client. */
import './aeven-fonts.css'
import { AppWebEntry } from '@aeven/client-web'

// Aeven Web keeps the files and pictures a reader has seen in a service worker's cache. Only a page served over
// HTTPS registers it: the desktop window reads its files from the same machine and needs no second copy.
if (location.protocol === 'https:' && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
    // A browser that refuses the worker, such as one in private mode, reads every file from the Host as before.
  })
}

const el = document.getElementById('root')
if (el === null) throw new Error('web app: missing #root')
void new AppWebEntry(el).run()
