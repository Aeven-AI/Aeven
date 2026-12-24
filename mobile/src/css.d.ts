/** Class names of a web CSS module, by their name in the source. */
declare module '*.module.css' {
  const names: Readonly<Record<string, string>>
  export default names
}
