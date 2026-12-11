import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

function cspOf(relative) {
  const html = read(relative);
  const match = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert.ok(match, `${relative} 缺少 CSP`);
  return match[1];
}

test('privileged pages keep scripts same-origin and allow only the game endpoints', () => {
  for (const relative of [
    'xyzw-build/frontend/console.html',
    'xyzw-build/frontend/bin-login.html',
    'xyzw-build/frontend/scheduler.html',
  ]) {
    const policy = cspOf(relative);
    assert.match(policy, /default-src 'self'/);
    assert.match(policy, /script-src 'self'(?:;|$)/);
    assert.doesNotMatch(policy, /script-src[^;]*unsafe-(?:inline|eval)/);
    assert.match(policy, /connect-src 'self' https:\/\/xxz-xyzw\.hortorgames\.com wss:\/\/xxz-xyzw\.hortorgames\.com/);
    assert.match(policy, /frame-src 'none'/);
    assert.match(policy, /object-src 'none'/);
    assert.match(policy, /base-uri 'none'/);
    assert.match(policy, /form-action 'self'/);
  }
});

test('bin query imports reject cross-origin and non-http URLs before fetching', () => {
  const source = read('xyzw-build/frontend/src/views/BinLoginView.vue');
  assert.match(source, /function queryImportUrl\(value\)/);
  assert.match(source, /target\.origin !== location\.origin/);
  assert.match(source, /只允许导入当前本机页面同源地址，已拒绝跨域地址/);
  assert.match(source, /只允许通过 HTTP\(S\) 导入本机文件/);
  assert.match(source, /fetch\(queryImportUrl\(tokenUrl\)\)/);
  assert.match(source, /fetch\(queryImportUrl\(binUrl\)\)/);
  assert.doesNotMatch(source, /fetch\(tokenUrl\)/);
  assert.doesNotMatch(source, /fetch\(binUrl\)/);
});

test('native command queue retains claimed work until completion', () => {
  const source = read('mobile/android-shell/app/src/main/java/com/datouy/xyzwgame/NativeService.java');
  assert.match(source, /row\.put\("state", COMMAND_PROCESSING\)/);
  assert.match(source, /if \(claimed\.length\(\) > 0\) NativeState\.write\(context, COMMANDS_STATE, commands\.toString\(\)\)/);
  assert.doesNotMatch(source, /NativeState\.write\(context, COMMANDS_STATE, "\[\]"\)/);
  assert.match(source, /public String recoverCommands\(String ignored\)/);
  assert.match(source, /结果未确认；为避免重复执行，未自动重跑/);
  assert.match(source, /if \(!hasResult\(results, id\)\)/);
  assert.match(source, /private static boolean hasResult\(JSONArray results, String id\)/);
  assert.match(source, /public String commandResult\(String payload\)/);
  assert.match(source, /\.put\("pending", true\)/);
  assert.match(source, /\.put\("pending", false\)/);
  assert.match(source, /后台命令结果已过期，请刷新状态后确认/);
});

test('duplicate command detection and insertion share one queue lock', () => {
  const source = read('mobile/android-shell/app/src/main/java/com/datouy/xyzwgame/NativeService.java');
  const command = source.slice(source.indexOf('public String command(String payload)'), source.indexOf('/** Called by the hidden scheduler page. */'));
  const lock = command.indexOf('synchronized (QUEUE_LOCK)');
  const duplicate = command.indexOf('findDuplicate(commands, action, commandPayload)');
  const insert = command.indexOf('commands.put(row)');
  assert.ok(lock >= 0 && duplicate > lock && insert > duplicate, '重复检测和入队必须位于同一临界区');
  assert.match(command, /\.put\("duplicate", true\)/);
  assert.match(command, /后台命令队列已满，请等待当前命令完成/);
});

test('system destruction preserves enabled state while explicit stop disables it', () => {
  const source = read('mobile/android-shell/app/src/main/java/com/datouy/xyzwgame/SchedulerService.java');
  const destroy = source.slice(source.indexOf('public void onDestroy()'), source.indexOf('public IBinder onBind'));
  assert.match(destroy, /stopScheduler\(\)/);
  assert.doesNotMatch(destroy, /disableScheduler\(\)/);
  assert.match(source, /if \(ACTION_STOP\.equals\(action\)\) \{[\s\S]*disableScheduler\(\)/);
  assert.match(source, /System destruction never calls this/);
  assert.match(source, /START_STICKY/);
});

test('scheduler renderer crashes are isolated to Android 8 and recover safely', () => {
  const source = read('mobile/android-shell/app/src/main/java/com/datouy/xyzwgame/SchedulerService.java');
  assert.match(source, /Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.O/);
  assert.match(source, /class Api26SchedulerWebViewClient extends WebViewClient/);
  assert.match(source, /boolean onRenderProcessGone\(WebView view, RenderProcessGoneDetail detail\)/);
  assert.match(source, /mainHandler\.removeCallbacks\(schedulerRestart\)/);
  assert.match(source, /mainHandler\.postDelayed\(schedulerRestart, 1000\)/);
  assert.match(source, /后台调度页面进程已停止，正在重新加载/);
});

test('boot recovery starts only an explicitly enabled service and surfaces damaged state', () => {
  const source = read('mobile/android-shell/app/src/main/java/com/datouy/xyzwgame/BootReceiver.java');
  assert.match(source, /NativeState\.readBoolean\(context, "background-enabled", false\)/);
  assert.match(source, /if \(!NativeState\.readBoolean[\s\S]*return;/);
  assert.match(source, /SchedulerService\.start\(context\)/);
});

test('android manifest declares the foreground service, boot receiver and required permissions', () => {
  const manifest = read('mobile/android-shell/app/src/main/AndroidManifest.xml');
  for (const permission of [
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
    'android.permission.WAKE_LOCK',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.RECEIVE_BOOT_COMPLETED',
  ]) assert.match(manifest, new RegExp(permission.replaceAll('.', '\\.')));
  assert.match(manifest, /android:name="\.SchedulerService"/);
  assert.match(manifest, /android:foregroundServiceType="dataSync"/);
  assert.match(manifest, /android:stopWithTask="false"/);
  assert.match(manifest, /android:name="\.BootReceiver"/);
  assert.match(manifest, /android.intent.action.BOOT_COMPLETED/);
  assert.match(manifest, /android.intent.action.MY_PACKAGE_REPLACED/);
});

test('android loopback pages stay reachable on API 23 and restricted from API 24', () => {
  const manifest = read('mobile/android-shell/app/src/main/AndroidManifest.xml');
  const api23 = read('mobile/android-shell/app/src/main/res/values/security.xml');
  const api24 = read('mobile/android-shell/app/src/main/res/values-v24/security.xml');
  const network = read('mobile/android-shell/app/src/main/res/xml/network_security_config.xml');

  assert.match(manifest, /android:usesCleartextTraffic="@bool\/uses_cleartext_traffic"/);
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
  assert.match(api23, /<bool name="uses_cleartext_traffic">true<\/bool>/);
  assert.match(api24, /<bool name="uses_cleartext_traffic">false<\/bool>/);
  assert.match(network, /<base-config cleartextTrafficPermitted="false"\s*\/>/);
  assert.match(network, /<domain-config cleartextTrafficPermitted="true">/);
  assert.match(network, /<domain includeSubdomains="false">127\.0\.0\.1<\/domain>/);
  assert.doesNotMatch(network, /localhost/);
});

test('windows launcher isolates app directory and owns worker lifetime', () => {
  const source = read('scripts/exe-launcher.cs');
  assert.match(source, /EnsurePayload\(ReadOption\(args, "--app-dir"\)\)/);
  assert.match(source, /private static string EnsurePayload\(string requestedDirectory\)/);
  assert.match(source, /Path\.GetFullPath\(Environment\.ExpandEnvironmentVariables\(requestedDirectory\.Trim\(\)\)\)/);
  assert.match(source, /if \(value == "--app-dir"\)[\s\S]*index \+= 1;[\s\S]*continue;/);
  assert.match(source, /value\.StartsWith\("--app-dir=", StringComparison\.OrdinalIgnoreCase\)\) continue;/);
  assert.match(source, /arguments\.Append\(" --no-background"\)/);
  assert.match(source, /arguments\.Append\(" --port "\)\.Append\(ReadBackgroundPort\(args\)\)/);
  assert.match(source, /ReadOption\(args, "--background-state"\)/);
  assert.match(source, /XYZW_BACKGROUND_VAULT_FILE/);
  assert.match(source, /--app-dir <目录>/);
});

test('page clients never describe accepted Android work as completed', () => {
  const tasks = read('xyzw-build/frontend/src/admin/views/TasksView.vue');
  const features = read('xyzw-build/frontend/src/admin/views/FeaturesView.vue');
  assert.match(tasks, /已提交后台执行，等待后台处理结果/);
  assert.match(tasks, /后台服务执行完成/);
  assert.match(features, /重试命令已提交后台，等待后台处理结果/);
  assert.match(features, /解除命令已提交后台，等待后台处理结果/);
  assert.match(features, /已提交不代表已经执行完成/);
  assert.doesNotMatch(features, /worker \? '运行中' : '未运行'/);
});

test('android profile describes keystore and bounded foreground service behavior', () => {
  const profile = read('xyzw-build/frontend/src/admin/views/ProfileView.vue');
  assert.match(profile, /Android Keystore 加密/);
  assert.match(profile, /独立前台服务执行，不依赖控制台页面定时器/);
  assert.match(profile, /Android 15 对 dataSync 前台服务有时限/);
  assert.doesNotMatch(profile, /正在执行的命令可能被系统暂停/);
  assert.doesNotMatch(profile, /仅本机 WebView/);
});

test('credential pages describe the active secure store instead of legacy browser storage', () => {
  const profile = read('xyzw-build/frontend/src/admin/views/ProfileView.vue');
  const binLogin = read('xyzw-build/frontend/src/views/BinLoginView.vue');
  assert.match(profile, /getCredentialStatus/);
  assert.match(profile, /Windows DPAPI 加密/);
  assert.match(profile, /Android Keystore 加密/);
  assert.doesNotMatch(profile, /浏览器本地存储，不上传云端/);
  assert.match(binLogin, /Android Keystore/);
  assert.match(binLogin, /Windows DPAPI/);
  assert.doesNotMatch(binLogin, /IndexedDB \$\{/);
});

test('the obsolete browser game scheduler is not shipped', () => {
  assert.equal(fs.existsSync(path.join(root, 'xyzw-build/frontend/src/admin/lib/accountScheduler.js')), false);
  const scheduler = read('xyzw-build/frontend/src/admin/lib/backgroundScheduler.js');
  assert.match(scheduler, /never schedules game[\s\S]*work in the browser/);
  assert.match(scheduler, /requestJson\('\/api\/background\/run'/);
  assert.doesNotMatch(scheduler, /createAccountScheduler/);
});
