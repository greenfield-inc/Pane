package expo.modules.panecontent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class ContentOwnerTest {
  private val pane = "com.dcouple.pane.mobile"

  @Test
  fun anotherAppsProviderIsRead() {
    assertNull(ContentOwner.refusal("com.google.android.apps.photos.contentprovider", "com.google.android.apps.photos", pane))
    // A provider this app can't see resolves to no package: it is not Pane's.
    assertNull(ContentOwner.refusal("media", null, pane))
  }

  @Test
  fun panesOwnProvidersAreRefusedByOwnerNotBySpelling() {
    assertEquals("Pane's own provider", ContentOwner.refusal("$pane.FileSystemFileProvider", pane, pane))
    // An authority that does not start with the package name is still Pane's when Pane owns it.
    assertEquals("Pane's own provider", ContentOwner.refusal("androidx.startup.pane", pane, pane))
  }

  @Test
  fun aUserPrefixNeverGetsPast() {
    // Android strips `0@` and resolves Pane's own provider, so any `user@` form is refused outright.
    assertNotNull(ContentOwner.refusal("0@$pane.FileSystemFileProvider", null, pane))
    assertNotNull(ContentOwner.refusal("10@$pane.ImagePickerFileProvider", null, pane))
    assertNotNull(ContentOwner.refusal("0@$pane.ClipboardFileProvider", null, pane))
    // The caller passes the decoded authority, so `0%40` arrives here as `0@`.
    assertNotNull(ContentOwner.refusal("0@$pane.FileSystemFileProvider", pane, pane))
  }

  @Test
  fun onlyTheClipboardProviderIsLetThrough() {
    assertNull(ContentOwner.refusal("$pane.ClipboardFileProvider", pane, pane))
    assertNotNull(ContentOwner.refusal("$pane.ClipboardFileProvider.evil", pane, pane))
    assertNotNull(ContentOwner.refusal("", null, pane))
    assertNotNull(ContentOwner.refusal(null, null, pane))
  }
}
