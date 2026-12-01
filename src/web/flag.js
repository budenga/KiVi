// Classic script, loaded before any module (tools/build_web.py --web adds it): tells
// shared code it runs in the read-only web build, where no token is ever used
// (ui.js drops the accounts from the settings it reads).
globalThis.__KIVI_WEB__ = true;
