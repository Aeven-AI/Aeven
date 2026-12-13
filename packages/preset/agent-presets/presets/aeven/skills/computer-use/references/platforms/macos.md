# Computer use on macOS

- Name an app by its name or bundle id (`com.apple.TextEdit`); `launch_app` opens it without bringing it forward.
- Use `invoke_menu` with the menu path for menu-bar commands.
- An Open or Save panel belongs to a separate process: `window_owner_pid_mismatch` names its `owner_pid`; target that pid.
- Text input into Catalyst apps can fail without an error, as in Electron apps (see the skill's Electron section): read the field back, and use the foreground fallback when it did not take.
- To keep a long task or a foreground step off their screen, create a virtual display with `agent_display` (`action: "create"`, `width`, `height`, the same `session`) and move the app's window into the returned rectangle with `set_window_frame`. Windows the app opens stay there too. Say in one sentence that the window moved off their screen. When the work is done, `agent_display` with `action: "remove"` and the `display_id` returns its windows to the main screen; ending the session removes it as well.
- In the desktop app the permissions belong to Aeven; with a separate Cua Driver install they belong to CuaDriver.
