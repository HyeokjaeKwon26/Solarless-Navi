const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('patched Capacitor CLI extracts its real Android plugin template with the installed tar version', async () => {
    const cliRoot = path.dirname(require.resolve('@capacitor/cli/package.json'));
    const { extractTemplate } = require(path.join(cliRoot, 'dist/util/template.js'));
    const destination = await fs.mkdtemp(path.join(os.tmpdir(), 'solarless-cap-template-'));
    try {
        await extractTemplate(path.join(cliRoot, 'assets/capacitor-cordova-android-plugins.tar.gz'), destination);
        const gradle = await fs.readFile(path.join(destination, 'build.gradle'), 'utf8');
        assert.match(gradle, /com.android.library/);
        assert.ok((await fs.stat(path.join(destination, 'src/main/AndroidManifest.xml'))).isFile());
    } finally {
        await fs.rm(destination, { recursive: true, force: true });
    }
});

test('Capacitor CLI cleanup supports sync and async glob patterns with its locked dependencies', async () => {
    const fromCli = require('node:module').createRequire(require.resolve('@capacitor/cli/package.json'));
    const remove = fromCli('tslib').__importDefault(fromCli('rimraf')).default;
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'solarless-cli-'));
    try {
        for (const name of ['keep.txt', 'plugin.tmp', 'plugin.cache']) {
            await fs.writeFile(path.join(directory, name), name);
        }
        const options = { glob: { cwd: directory, absolute: true } };
        remove.sync('*.tmp', options);
        assert.deepEqual((await fs.readdir(directory)).sort(), ['keep.txt', 'plugin.cache']);
        await remove('*.cache', options);
        assert.deepEqual(await fs.readdir(directory), ['keep.txt']);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});
