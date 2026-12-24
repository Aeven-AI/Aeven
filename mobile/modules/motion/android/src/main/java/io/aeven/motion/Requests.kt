package io.aeven.motion

import android.content.Context
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.Dispatcher

/** What a browser allows at a time over the one HTTP/2 connection to a server. */
private const val AT_ONCE = 100

/**
 * Let requests run side by side. OkHttp holds all but five for the same server back, and the client asks one server for
 * everything, about thirty things as it starts. Call it before the first client is made.
 */
fun allowManyRequests(context: () -> Context?) = OkHttpClientProvider.setOkHttpClientFactory {
  val builder = context()?.let { OkHttpClientProvider.createClientBuilder(it) } ?: OkHttpClientProvider.createClientBuilder()
  builder.dispatcher(Dispatcher().apply { maxRequests = AT_ONCE; maxRequestsPerHost = AT_ONCE }).build()
}
