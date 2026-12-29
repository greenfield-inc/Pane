/*
 * Included in every C and C++ file of the native modules that the Linux packages build from source
 * (CFLAGS and CXXFLAGS in the build workflows). glibc 2.38 gave fmod a new version, so a module built
 * on a newer Linux could not load on Ubuntu 22.04, which has glibc 2.35 (#2170). This asks for the
 * version every glibc has. scripts/after-pack.js fails a package that needs a newer glibc again.
 *
 * CFLAGS also reach the assembly files of the Rust crates in the packages, which can't hold C.
 */
#ifndef __ASSEMBLER__
#if defined(__linux__) && defined(__x86_64__)
__asm__(".symver fmod, fmod@GLIBC_2.2.5");
#elif defined(__linux__) && defined(__aarch64__)
__asm__(".symver fmod, fmod@GLIBC_2.17");
#endif
#endif
