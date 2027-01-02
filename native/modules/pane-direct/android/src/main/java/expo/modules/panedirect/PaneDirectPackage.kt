package expo.modules.panedirect

import android.app.Application
import android.content.Context
import com.facebook.react.modules.network.OkHttpClientProvider
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import okhttp3.Dispatcher

/**
 * OkHttp runs 5 requests at once per host, and every computer the app reaches through this module
 * has the host 127.0.0.1. The app's client gets room for several computers, each with an open
 * event stream. Set before React Native makes its first client.
 */
private const val MAX_REQUESTS_PER_HOST = 32

class PaneDirectPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
    listOf(object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) {
        OkHttpClientProvider.setOkHttpClientFactory {
          OkHttpClientProvider.createClientBuilder(application)
            .dispatcher(Dispatcher().apply { maxRequestsPerHost = MAX_REQUESTS_PER_HOST })
            .build()
        }
      }
    })
}
