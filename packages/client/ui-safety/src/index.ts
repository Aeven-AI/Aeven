/**
 * Report and block surface plugin, node half. Pure UI plugin: the empty apply exists so the plugin can appear in a
 * Loader composition; the client half ships via exports["./client"]. The native app's roster is its one user.
 */

/** Host plugin body — no host-side behavior for this surface plugin. */
export function apply(): void {}
