// @vitest-environment jsdom
/** The missing-file dialog: closed until a file is reported, then naming the file, with one way out. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MissingFileDialog, type MissingFileDialogProps } from '../src/client/MissingFileDialog.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup() })

/** English copy with `{name}` filled in, as the locale plugin's `t` gives it. */
const t = ((key: keyof typeof en, params?: Record<string, unknown>) =>
  en[key].replace('{name}', typeof params?.['name'] === 'string' ? params['name'] : '')) as MissingFileDialogProps['t']

function dialog(path: string | undefined, close = vi.fn()) {
  const props = { useMissing: (select: (snapshot: { path: string | undefined }) => unknown) => select({ path }), close, t }
  render(<MissingFileDialog {...(props as unknown as MissingFileDialogProps)} />)
  return close
}

describe('missing-file dialog', () => {
  it('renders nothing while no file is reported', () => {
    dialog(undefined)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names the reported file and closes from its button', () => {
    const close = dialog('/Users/someone/Projects/website/site/src/Navigation.jsx')
    expect(screen.getByText('“Navigation.jsx” isn’t available here. It may have been made on another of your devices.')).not.toBeNull()
    const [closeButton] = screen.getAllByRole('button', { name: en['missing.close'] }).slice(-1)
    fireEvent.click(closeButton as HTMLElement)
    expect(close).toHaveBeenCalled()
  })
})
