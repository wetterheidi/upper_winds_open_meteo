import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const read = (file) => readFileSync(resolve(root, file), 'utf8');

describe('Versionsnummer', () => {
    it('ist in package.json, Android und iOS gleich', () => {
        const { version } = JSON.parse(read('package.json'));
        expect(read('android/app/build.gradle').match(/versionName "([^"]+)"/)[1]).toBe(version);
        const ios = [...read('ios/App/App.xcodeproj/project.pbxproj').matchAll(/MARKETING_VERSION = ([^;]+);/g)].map(m => m[1]);
        expect(new Set(ios)).toEqual(new Set([version]));
    });
});

describe('Übersetzungen', () => {
    const flatten = (obj, prefix = '') => Object.entries(obj).flatMap(([k, v]) =>
        (typeof v === 'object' ? flatten(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
    const [de, en] = ['de', 'en'].map(lang => flatten(JSON.parse(read(`public/locales/${lang}.json`))));

    it('sind in beiden Sprachen vollständig', () => {
        expect([...de].sort()).toEqual([...en].sort());
    });

    it('enthalten jeden im Code fest verwendeten Schlüssel', () => {
        const known = new Set(en);
        const files = ['src/core', 'src/ui-web', 'src/ui-mobile'].flatMap(dir => readdirSync(resolve(root, dir))
            .filter(f => /\.(js|html)$/.test(f) && !f.includes('.test.')).map(f => `${dir}/${f}`));
        const missing = files.flatMap(file => [...read(file).matchAll(/I18n\.t\(\s*'([^']+)'\s*[,)]|data-i18n(?:-title)?="([^"]+)"/g)]
            .map(m => m[1] ?? m[2]).filter(key => !known.has(key)).map(key => `${file}: ${key}`));
        expect(missing).toEqual([]);
    });

    it('sind für jeden Tooltip in den HTML-Seiten vorgesehen', () => {
        // Wetter und Planer: Tooltip setzt updateLockStatesUI (gesperrt/entsperrt)
        const setInCode = ['Weather', 'Planner'];
        const missing = ['src/ui-web/index.html', 'src/ui-mobile/index.html'].flatMap(file =>
            [...read(file).matchAll(/\stitle="([^"]*)"(?!\s*data-i18n-title=)/g)]
                .map(m => m[1]).filter(title => !setInCode.includes(title)).map(title => `${file}: ${title}`));
        expect(missing).toEqual([]);
    });
});
