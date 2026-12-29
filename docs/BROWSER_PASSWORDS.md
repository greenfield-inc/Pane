# Passwords in browser tabs

Pane's browser tabs have no password manager built in, and browser extensions
don't run in them. To sign in to a page beside your agent:

- **On a paired desktop, look for Live from** followed by the computer's
  name. Web tabs opened by an agent start on that computer's live page.
  Press **Take over**, sign in, then press **Hand to** to let the agent
  continue. If you chose **Back to my copy**, press **View live** first.
  Sign-ins on a copy stay on the computer showing it. If the host needs
  an update to stream the page, you can sign in on the host itself.
- **Let the agent sign in.** Save the site's password or PIN in
  Settings → Secrets, and your agent fills it without seeing it
  ([Filling secrets](BROWSER_AGENTS.md#filling-secrets)). Save its website too,
  and the agent starts there.
- **Open in your browser.** On the computer that runs the tab, the address
  bar's **Open in your browser** button (the arrow out of a box, after Copy
  URL) opens the page in your default browser, where your password manager's
  extension already works. The button is also available on your own copy
  of a tab. On a desktop connected to a remote host, it opens the address this computer
  reaches the host's port at. A `.html` page, such as a Session's status
  page, opens there too; when the page is on the host, Pane opens a copy of
  it and the files beside it that it uses. When the page can't open, the
  button's tooltip says why, and clicking it shows the reason under the
  address bar.
- **Try your password manager's desktop app.** Some fill the focused field in
  any app, which may include a Pane browser tab.

![A paired desktop showing Live from studio-mac and Take over above a sign-in form](screenshots/paired-browser.png)

## Desktop apps and Pane tabs

What each app offers, from its own documentation. None of these has been
tested with Pane yet.

| Password manager | macOS | Windows | Linux |
|---|---|---|---|
| 1Password 8 | Universal Autofill: click the field, press `⌘\` | Auto-Type: click the username field, press `Ctrl+Shift+Space`, pick the login | Copy and paste from Quick Access |
| Bitwarden | Copy and paste | Auto-type, where your account has it | Copy and paste |
| KeePassXC | Global Auto-Type | Global Auto-Type | Global Auto-Type (X11; on Wayland, KeePassXC 2.8+ with desktop portal support, and you pick the entry) |
| NordPass | Copy and paste | Copy and paste | Copy and paste |

- **1Password on macOS** (untested with Pane) needs the Accessibility
  permission (System Settings › Privacy & Security › Accessibility).
  1Password treats Pane as an app, not a browser, so it doesn't see which site
  the tab shows. When it asks whether the login may fill in Pane, choose
  **Allow Once**: **Always Allow** links the login to all of Pane, so it would
  be offered on every site. See 1Password's
  [Universal Autofill guide](https://support.1password.com/mac-universal-autofill/).
- **1Password on Windows**: turn on Auto-Type in Settings › General. See
  [Auto-Type](https://support.1password.com/windows-auto-type/).
- **Bitwarden and KeePassXC** match a login to the focused window's title, and
  Pane's window title shows the project and Pane, not the tab's site. In
  KeePassXC, pick the entry from Auto-Type's selection dialog, or give the
  entry a window title pattern with your project's name, such as
  `*my-project*`. Bitwarden's Windows auto-type is still rolling out.
- **NordPass** fills only in browsers and mobile apps
  ([NordPass help](https://support.nordpass.com/hc/en-us/articles/360003613497-How-does-autofill-work)).

Filling inside the tab from a password manager's extension is tracked in
[#1442](https://github.com/greenfield-inc/Pane/issues/1442).
