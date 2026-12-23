package expo.modules.panecontent

/** Whose a `content://` item is. Plain Kotlin, so it is tested without a device. */
internal object ContentOwner {
  /**
   * Why a `content://` item must not be read, or null when it is another app's. Pane's own providers can name
   * Pane's private files, and Pane needs no grant to read them, so they are refused: by the package that owns
   * the provider, never by the authority's spelling (`0@<authority>` names the same provider). The one
   * exception serves nothing but images Pane itself put on the clipboard (expo-clipboard).
   */
  fun refusal(authority: String?, owner: String?, ownPackage: String): String? {
    if (authority.isNullOrEmpty()) return "No provider"
    if (authority.contains('@')) return "A provider named with a user"
    if (owner == ownPackage && authority != "$ownPackage.ClipboardFileProvider") return "Pane's own provider"
    return null
  }
}
