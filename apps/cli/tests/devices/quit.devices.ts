/** Quitting: a device stops by itself, whatever it was doing, and what it made before is on the other devices. */
import { join } from 'node:path'
import { make, put, same, shows } from './actions.ts'
import { onDevices } from './devices.ts'

onDevices('quitting', { mac: { kind: 'desktop' }, cloud: { kind: 'cloud' } }, {
  alone: {
    // `Host.stop` fails when a device had to be forced. Syncthing waits 10 s for a connection made moments before.
    'a device quits by itself right after it synced a file with another one': async ({ all, mac, cloud }) => {
      await shows(all, await make(mac, 'quit', 'one'), 'one')
      const folders = { mac: mac.folder, cloud: cloud.folder }
      for (const device of [mac, cloud]) {
        await device.switchOff()
        await device.switchOn()
        put(join(device.folder, `chats/${device.name}.txt`), 'last')
        await same(folders, `chats/${device.name}.txt`, 'last')
        await device.switchOff()
        await device.switchOn()
      }
    },
  },
})
