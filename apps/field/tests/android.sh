#!/usr/bin/env bash
set -euo pipefail
: "${ANDROID_HOME:?Android SDK required}"
: "${DATABASE_URL:?Disposable simulation database required}"
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test -c /dev/kvm
sudo chgrp "$(id -gn)" /dev/kvm
sudo chmod g+rw /dev/kvm
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
image="system-images;android-35;google_apis;x86_64"
sdkmanager "platform-tools" "emulator" "$image" "platforms;android-36" "build-tools;36.0.0"
emulator -accel-check
echo no | avdmanager create avd --name field_test --package "$image"

(
  cd apps/field
  node_modules/.bin/expo prebuild --platform android --no-install
  cd android
  # Permit only the emulator's reverse-forwarded loopback connection in this temporary APK.
  mkdir -p app/src/main/res/xml
  cat >app/src/main/res/xml/drill_network.xml <<'XML'
<network-security-config>
  <base-config cleartextTrafficPermitted="false"/>
  <domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">127.0.0.1</domain></domain-config>
</network-security-config>
XML
  sed -i 's|<application\b|<application android:networkSecurityConfig="@xml/drill_network"|' app/src/main/AndroidManifest.xml
  grep -q drill_network app/src/main/AndroidManifest.xml
  NODE_ENV=production ./gradlew --no-daemon --max-workers=2 -PreactNativeArchitectures=x86_64 :app:assembleRelease
)

export ANDROID_SERIAL=emulator-5554
emulator @field_test -port 5554 -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -accel on -memory 3072 >"$RUNNER_TEMP/emulator.log" 2>&1 &
emulator_pid=$!
trap 'kill "$emulator_pid" 2>/dev/null || true' EXIT
timeout 180 adb wait-for-device
timeout 240 bash -c 'until adb shell getprop sys.boot_completed | grep -q 1; do sleep 3; done'
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
adb shell wm size 1080x3200
adb shell wm density 240
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb install apps/field/android/app/build/outputs/apk/release/app-release.apk
.venv/bin/alembic -c db/alembic.ini upgrade head
.venv/bin/python -m apps.api.seed
.venv/bin/python apps/field/tests/android.py
