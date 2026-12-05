'use client';
// Tells the admin's own scripts (client/admin, client/i18n) that React has finished taking over the admin page, so they
// can start changing it (menus, tables, language) without React finding something it didn't draw. (The shop's pages are
// plain HTML with no React on the phone, so their scripts start at once — client/dom.ts whenReady.)
import { useEffect } from 'react';

declare global { interface Window { __smHydrated?: boolean } }

export function Hydrated() {
  useEffect(() => {
    window.__smHydrated = true;
    window.dispatchEvent(new Event('sm:hydrated'));
  }, []);
  return null;
}
