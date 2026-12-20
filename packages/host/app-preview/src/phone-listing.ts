/**
 * What a phone app says of itself in the stores, kept in the app's own folder, so it travels with the project to the
 * person's other devices and the agent edits it as any file: the name and description in `store.config.json`, in the
 * format of Expo's own store tools, the icon `app.json` names, and the screenshots in `store/screenshots`.
 * @module
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'

/** A file as a listing looks at it: where it is, a stamp that changes with it, and at least its first four bytes. */
export interface LookedAtFile {
  readonly path: string
  readonly stamp: string
  readonly head: Uint8Array
}

/**
 * The files of an app's folder, each named by its `/`-joined place in it. {@link diskFiles} reads a folder of the
 * person's own computer; a Host that several accounts share answers with files it has checked the reader may reach.
 */
export interface AppFiles {
  /** A file's bytes; undefined for none. */
  read(place: string): Promise<Uint8Array | undefined>
  /** A file without its content; undefined for none and for a folder. */
  look(place: string): Promise<LookedAtFile | undefined>
  /** The names in a folder; none for a missing folder. */
  list(folder: string): Promise<readonly string[]>
  /** Write files whole, each in folders made where missing, and remove others; one that is not there is passed over. */
  change(written: ReadonlyArray<{ readonly place: string; readonly bytes: Uint8Array }>, removed: readonly string[]): Promise<void>
}

/** A picture of a listing: where it is, so a page shows it as any file of the app and a change of words sends none. */
export interface ListedPicture {
  /** Absolute path. */
  readonly path: string
  /** Changes whenever the picture does. */
  readonly stamp: string
}

/** An app's store listing. */
export interface PhoneListing {
  readonly name: string
  /** Empty while the app has none. */
  readonly description: string
  /** Absent while the app has none. */
  readonly icon?: ListedPicture
  /** The screenshots in their order, with their file names. */
  readonly screenshots: ReadonlyArray<ListedPicture & { readonly file: string }>
  /** What Google Play asks of a listing that this one lacks, in the order it is shown. */
  readonly missing: readonly ListingGap[]
}

/** A part of the listing Google Play asks for. */
export type ListingGap = 'icon' | 'name' | 'description' | 'screenshots'

/** A change to a listing; a part left out stays. */
export interface ListingChange {
  readonly name?: string
  readonly description?: string
  /** A PNG. */
  readonly icon?: Uint8Array
  /** A PNG or JPEG, added after the others. */
  readonly addScreenshot?: Uint8Array
  /** File name of a screenshot to remove. */
  readonly removeScreenshot?: string
}

/** The file Expo's store tools read a listing from. */
const LISTING_FILE = 'store.config.json'
/** Where the screenshots are kept. */
const SCREENSHOTS = 'store/screenshots'
/** The place the app's icon is written to. */
const ICON = './assets/icon.png'
/** The language a new listing is written in. */
const LANGUAGE = 'en-US'
/** The longest name either store takes. */
const NAME_LENGTH = 30
/** The fewest screenshots Google Play takes. */
const SCREENSHOT_COUNT = 2

/** A listing that cannot be read or changed as asked: a settings file that is no JSON, or a picture no store takes. */
export class ListingError extends Error {
  /** @param message - what is wrong. */
  constructor(message: string) {
    super(message)
    this.name = 'ListingError'
  }
}

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : {}

/** Read a JSON file's object; undefined when there is no such file. */
async function readFields(files: AppFiles, place: string): Promise<Fields | undefined> {
  const bytes = await files.read(place)
  if (bytes === undefined) return undefined
  try {
    return fields(JSON.parse(Buffer.from(bytes).toString('utf8')))
  } catch {
    // Only the parser throws here.
    throw new ListingError(`${place} is not valid JSON.`)
  }
}

const writeFields = (files: AppFiles, place: string, value: Fields): Promise<void> =>
  files.change([{ place, bytes: Buffer.from(`${JSON.stringify(value, null, 2)}\n`) }], [])

/**
 * The files of an app's folder on this computer, read and written directly.
 * @param root - the app's folder.
 * @returns its files.
 */
export function diskFiles(root: string): AppFiles {
  const at = (place: string): string => join(root, ...place.split('/'))
  return {
    // A file that cannot be read cannot be written either, which the write says.
    read: place => readFile(at(place)).catch(() => undefined),
    look: async (place) => {
      const file = await open(at(place)).catch(() => undefined)
      if (file === undefined) return undefined
      try {
        const { bytesRead, buffer } = await file.read(Buffer.alloc(4), 0, 4, 0)
        const { mtimeMs, size } = await file.stat()
        return { path: at(place), stamp: `${String(mtimeMs)}:${String(size)}`, head: buffer.subarray(0, bytesRead) }
      } catch {
        // A folder opens but cannot be read.
        return undefined
      } finally {
        await file.close()
      }
    },
    list: folder => readdir(at(folder)).catch(() => []),
    change: async (written, removed) => {
      for (const { place, bytes } of written) {
        const file = at(place)
        await mkdir(dirname(file), { recursive: true })
        // Nothing reads it half written.
        const temporary = `${file}.${randomUUID()}.tmp`
        await writeFile(temporary, bytes)
        await rename(temporary, file)
      }
      for (const place of removed) await rm(at(place), { force: true })
    },
  }
}

/** The type of a picture a store takes, read off its first bytes. */
function pictureType(bytes: Uint8Array): 'png' | 'jpeg' | undefined {
  const starts = (...head: number[]): boolean => head.every((byte, at) => bytes[at] === byte)
  return starts(0x89, 0x50, 0x4e, 0x47) ? 'png' : starts(0xff, 0xd8, 0xff) ? 'jpeg' : undefined
}

/** A picture file, known by its first bytes; undefined for a missing file and one that is no such picture. */
async function picture(files: AppFiles, place: string): Promise<ListedPicture | undefined> {
  const file = await files.look(place)
  return file === undefined || pictureType(file.head) === undefined ? undefined : { path: file.path, stamp: file.stamp }
}

/** The listing's texts in its first language, with that language. */
function textsOf(listing: Fields): { readonly language: string; readonly texts: Fields } {
  const info = fields(fields(listing.apple).info)
  const language = Object.keys(info)[0] ?? LANGUAGE
  return { language, texts: fields(info[language]) }
}

const textOf = (value: unknown): string => typeof value === 'string' ? value : ''

/**
 * Read an app's listing.
 * @param files - the app's files.
 * @returns the listing; an app without one has its own name and no description.
 */
export async function readListing(files: AppFiles): Promise<PhoneListing> {
  const [app, listing] = await Promise.all([readFields(files, 'app.json'), readFields(files, LISTING_FILE)])
  const expo = fields(app?.expo)
  const { texts } = textsOf(listing ?? {})
  const name = textOf(texts.title) || textOf(expo.name)
  const description = textOf(texts.description)
  // An icon outside the app's folder is none of its own.
  const iconPlace = posix.normalize(textOf(expo.icon).replaceAll('\\', '/'))
  const icon = /^(?:\.$|\.\.(?:\/|$)|\/|[A-Za-z]:)/.test(iconPlace) ? undefined : await picture(files, iconPlace)
  const names = (await files.list(SCREENSHOTS)).filter(file => /\.(?:png|jpe?g)$/i.test(file))
    .sort((left, right) => left.localeCompare(right, 'en', { numeric: true }))
  const screenshots: Array<ListedPicture & { readonly file: string }> = []
  // One after another: looking at a picture may take reading it whole.
  for (const file of names) {
    const shot = await picture(files, `${SCREENSHOTS}/${file}`)
    if (shot !== undefined) screenshots.push({ file, ...shot })
  }
  const missing: ListingGap[] = [
    ...icon === undefined ? ['icon' as const] : [],
    ...name === '' || name.length > NAME_LENGTH ? ['name' as const] : [],
    ...description === '' ? ['description' as const] : [],
    ...screenshots.length < SCREENSHOT_COUNT ? ['screenshots' as const] : [],
  ]
  return { name, description, ...icon === undefined ? {} : { icon }, screenshots, missing }
}

/**
 * Change an app's listing.
 * @param files - the app's files.
 * @param change - what to change.
 * @throws ListingError when a picture is none the stores take.
 */
export async function changeListing(files: AppFiles, change: ListingChange): Promise<void> {
  if (change.name !== undefined || change.description !== undefined) {
    const listing = await readFields(files, LISTING_FILE) ?? { configVersion: 0 }
    const { language, texts } = textsOf(listing)
    const apple = fields(listing.apple)
    await writeFields(files, LISTING_FILE, {
      ...listing,
      apple: {
        ...apple,
        info: {
          ...fields(apple.info),
          [language]: {
            ...texts,
            ...change.name === undefined ? {} : { title: change.name },
            ...change.description === undefined ? {} : { description: change.description },
          },
        },
      },
    })
  }
  if (change.icon !== undefined) {
    if (pictureType(change.icon) !== 'png') throw new ListingError('The icon is not a PNG.')
    await files.change([{ place: posix.normalize(ICON), bytes: change.icon }], [])
    await changeApp(files, expo => ({ ...expo, icon: ICON }))
  }
  if (change.addScreenshot !== undefined) {
    const type = pictureType(change.addScreenshot)
    if (type === undefined) throw new ListingError('The screenshot is neither a PNG nor a JPEG.')
    const last = Math.max(0, ...(await files.list(SCREENSHOTS)).map(file => Number.parseInt(file, 10) || 0))
    await files.change([{ place: `${SCREENSHOTS}/${String(last + 1)}.${type === 'png' ? 'png' : 'jpg'}`, bytes: change.addScreenshot }], [])
  }
  if (change.removeScreenshot !== undefined && /^[^/\\]+\.(?:png|jpe?g)$/i.test(change.removeScreenshot)) {
    await files.change([], [`${SCREENSHOTS}/${change.removeScreenshot}`])
  }
}

/** Change the app's settings. */
async function changeApp(files: AppFiles, change: (expo: Fields) => Fields): Promise<void> {
  const app = await readFields(files, 'app.json')
  if (app === undefined) throw new ListingError('The app has no app.json.')
  await writeFields(files, 'app.json', { ...app, expo: change(fields(app.expo)) })
}

/**
 * The identifier the App Store knows an app by, which follows from its Android package while it has none of its own.
 * @param files - the app's files.
 * @returns the identifier, or undefined while the app has none.
 */
export async function readIdentifier(files: AppFiles): Promise<string | undefined> {
  const expo = fields((await readFields(files, 'app.json'))?.expo)
  // Apple takes no underscore in an identifier, which Android does.
  return textOf(fields(expo.ios).bundleIdentifier) || textOf(fields(expo.android).package).replace(/_/g, '-') || undefined
}

/**
 * Give an app the identifier the stores know it by, the same for iPhone and Android, unless it has one. It is written
 * in the app's settings, which travel with the project, and follows from the app's place, so two of the person's
 * devices that start at the same time choose the same one.
 * @param files - the app's files.
 * @param place - what names the app on every device: its conversation and folder.
 * @returns the identifier.
 */
export async function ensureIdentifier(files: AppFiles, place: string): Promise<string> {
  const known = await readIdentifier(files)
  const expo = fields((await readFields(files, 'app.json'))?.expo)
  const word = (textOf(expo.slug) || textOf(expo.name)).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^\d+/, '').slice(0, 30)
  const identifier = known ?? `app.aeven.${word || 'app'}${createHash('sha256').update(place).digest('hex').slice(0, 8)}`
  const ios = fields(expo.ios)
  const android = fields(expo.android)
  if (textOf(ios.bundleIdentifier) === '' || textOf(android.package) === '') {
    await changeApp(files, current => ({
      ...current,
      ios: { ...ios, bundleIdentifier: textOf(ios.bundleIdentifier) || identifier },
      // Android takes no hyphen in a name, which Apple does.
      android: { ...android, package: textOf(android.package) || identifier.replace(/-/g, '_') },
    }))
  }
  return textOf(ios.bundleIdentifier) || identifier
}
