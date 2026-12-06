// Timing marks start first, so a launch is measured from here.
import './src/features/perf/perfJourneys';
// Notify's alert buttons and background task load before the router, so a
// background launch (a button press, a data-only message) runs them too.
import './src/features/notify/notifyBackground';
// The widgets' background refresh defines its task here for the same reason.
import './src/features/widgets/widgetSync';
// Answers tapped on the Apple Watch can launch Pane in the background too.
import './src/features/watch/watchBackground';
import 'expo-router/entry';
