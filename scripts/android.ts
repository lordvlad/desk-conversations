/**
 * Android build driver (`bun scripts/android.ts <command>`), also exposed as the root `android:*` scripts.
 *
 *   web       build the PWA for the app: BASE_PATH=/ into dist-android/ (the Pages build is untouched)
 *   sync      web + `cap sync android` (copies dist-android/ into the Gradle project, regenerates plugin lists)
 *   debug     sync + `./gradlew assembleDebug`
 *   release   sync + `./gradlew assembleRelease` (signed when DC_KEYSTORE_PATH/… are set, otherwise unsigned)
 *   test      `./gradlew testDebugUnitTest` (Kotlin unit tests; no web build needed)
 *   gradle …  any other Gradle invocation, e.g. `bun scripts/android.ts gradle lintDebug`
 *
 * Everything heavy lives outside the root filesystem when the usual env vars point there (GRADLE_USER_HOME,
 * ANDROID_HOME, JAVA_HOME). If JAVA_HOME is unset and the machine's JDK is newer than 21, a portable JDK under
 * /data/cache/dc/jdk is used when present (AGP 9 / Gradle 9 are verified with JDK 21).
 */
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const ANDROID = join(ROOT, 'apps', 'android');
const GRADLE_DIR = join(ANDROID, 'android');
const WEB_OUT = 'dist-android';

async function run(cmd: string[], cwd: string, env: Record<string, string | undefined> = {}): Promise<void> {
  const proc = Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdout: 'inherit', stderr: 'inherit' });
  const code = await proc.exited;
  if (code !== 0) {
    console.error(`android: \`${cmd.join(' ')}\` exited with ${code}`);
    process.exit(code);
  }
}

async function portableJdk(): Promise<string | undefined> {
  const dir = '/data/cache/dc/jdk';
  const entries = await readdir(dir).catch(() => [] as string[]);
  const jdk = entries.find((e) => /^jdk-(17|21)/.test(e));
  return jdk ? join(dir, jdk) : undefined;
}

async function gradleEnv(): Promise<Record<string, string | undefined>> {
  const env: Record<string, string | undefined> = {};
  if (!process.env.JAVA_HOME) {
    const jdk = await portableJdk();
    if (jdk) env.JAVA_HOME = jdk;
  }
  return env;
}

async function buildWeb(): Promise<void> {
  await run(['bun', 'scripts/gen.ts'], ROOT);
  await run(['bun', 'scripts/build.ts'], ROOT, { BASE_PATH: '/', DIST_DIR: WEB_OUT });
}

async function sync(): Promise<void> {
  await buildWeb();
  await run(['bun', 'run', '--bun', 'cap', 'sync', 'android'], ANDROID);
}

async function gradle(...args: string[]): Promise<void> {
  await run(['./gradlew', '--no-daemon', ...args], GRADLE_DIR, await gradleEnv());
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case 'web':
    await buildWeb();
    break;
  case 'sync':
    await sync();
    break;
  case 'debug':
    await sync();
    await gradle('assembleDebug', ...rest);
    break;
  case 'release':
    await sync();
    await gradle('assembleRelease', ...rest);
    break;
  case 'test':
    await gradle('testDebugUnitTest', ...rest);
    break;
  case 'gradle':
    await gradle(...rest);
    break;
  default:
    console.error('usage: bun scripts/android.ts <web|sync|debug|release|test|gradle …>');
    process.exit(2);
}
