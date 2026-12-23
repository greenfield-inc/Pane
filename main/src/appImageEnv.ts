import { dropAppImageLaunchEnv } from './utils/env';

// Imported for its side effect, before anything spawns a process: commands Pane runs with a copy
// of process.env must not inherit the AppImage runtime's ARGV0, APPDIR and OWD.
dropAppImageLaunchEnv();
