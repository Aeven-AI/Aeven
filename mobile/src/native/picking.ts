/** What `<input type="file">` opens on a phone: its photos, or its files. */

import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'
import { fileAt, type NativeFile } from '../dom/blob'

/** MIME types of an `accept` list; an extension names its type. */
function acceptedTypes(accept: string): string[] {
  const EXTENSIONS: Readonly<Record<string, string>> = { '.md': 'text/markdown', '.zip': 'application/zip', '.json': 'application/json', '.txt': 'text/plain', '.csv': 'text/csv', '.p8': '*/*', '.skill': '*/*', '.aab': '*/*' }
  const types = accept.split(',').map(entry => entry.trim()).filter(entry => entry !== '').map(entry => entry.startsWith('.') ? EXTENSIONS[entry] ?? '*/*' : entry)
  return types.length === 0 || types.includes('*/*') ? ['*/*'] : types
}

/**
 * Let the reader choose files. A field for pictures or clips opens the photo library, any other one the files.
 * @returns the chosen files; none when the reader closes the picker.
 */
export async function pickFiles(accept: string, multiple: boolean): Promise<NativeFile[]> {
  const types = acceptedTypes(accept)
  if (types.every(type => /^(?:image|video)\//u.test(type))) {
    const kinds: ImagePicker.MediaType[] = [...types.some(type => type.startsWith('image/')) ? ['images' as const] : [], ...types.some(type => type.startsWith('video/')) ? ['videos' as const] : []]
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: kinds, allowsMultipleSelection: multiple, quality: 1, exif: false })
    return result.canceled ? [] : result.assets.map((asset, index) => fileAt(asset.uri, asset.fileName ?? `${asset.type === 'video' ? 'clip' : 'photo'}-${String(index + 1)}.${asset.uri.split('.').at(-1) ?? 'jpg'}`, asset.mimeType, asset.fileSize))
  }
  const result = await DocumentPicker.getDocumentAsync({ type: types, multiple, copyToCacheDirectory: true })
  return result.canceled ? [] : result.assets.map(asset => fileAt(asset.uri, asset.name, asset.mimeType, asset.size))
}
