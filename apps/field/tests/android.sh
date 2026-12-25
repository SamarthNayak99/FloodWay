#!/usr/bin/env bash
set -euo pipefail
: "${ANDROID_HOME:?Android SDK required}"
: "${DATABASE_URL:?Disposable simulation database required}"
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test -c /dev/kvm
sudo chgrp "$(id -gn)" /dev/kvm
sudo chmod g+rw /dev/kvm
# The SDK links PulseAudio even with -no-audio. Headless graphics use EGL/GL.
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends libpulse0 libasound2t64 libegl1 libgl1 libx11-6
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
image="system-images;android-35;google_apis;x86_64"
sdkmanager "platform-tools" "emulator" "$image" "platforms;android-36" "build-tools;36.0.0"
# Report only unresolved library names. The SDK launcher supplies its own Qt paths.
sdk_lib="$ANDROID_HOME/emulator/lib64"
qemu="$ANDROID_HOME/emulator/qemu/linux-x86_64/qemu-system-x86_64"
test -x "$qemu"
LD_LIBRARY_PATH="$sdk_lib:$sdk_lib/qt/lib:$sdk_lib/gles_swiftshader" ldd "$qemu" |
  awk '$2 == "=>" && $3 == "not" && $4 == "found" { print "Unresolved emulator library:", $1 }'
emulator -version
emulator -accel-check
export ANDROID_AVD_HOME="$RUNNER_TEMP/avd"
mkdir -p "$ANDROID_AVD_HOME"
avdmanager create avd --name field_test --package "$image" --device pixel_6 <<<no

echo "Starting Android emulator with KVM and software graphics"
df -h "$ANDROID_AVD_HOME"
adb start-server
export ANDROID_SERIAL=emulator-5554
boot_log="$RUNNER_TEMP/emulator.log"
emulator -avd field_test -port 5554 -no-window -no-audio -no-boot-anim \
  -no-snapshot -gpu software -accel on -memory 2048 -cores 2 \
  -camera-back none -camera-front none -partition-size 2048 >"$boot_log" 2>&1 &
emulator_pid=$!
trap 'kill "$emulator_pid" 2>/dev/null || true' EXIT

boot_failure() {
  echo "::error::$1"
  timeout 10 adb devices -l || true
  df -h "$ANDROID_AVD_HOME"
  # Only show startup diagnostics, before any test credentials exist.
  tail -n 80 "$boot_log" | grep -Eiv 'token|secret|password|auth|cookie|private|credential|jwt|key' | sed 's/^/emulator: /' || true
  exit 1
}

deadline=$((SECONDS + 300))
state=""
while true; do
  kill -0 "$emulator_pid" 2>/dev/null || boot_failure "Emulator exited before boot"
  (( SECONDS < deadline )) || boot_failure "Timed out waiting for Android boot"
  current=$(timeout 8 adb get-state 2>/dev/null || true)
  if [[ "$state" != "$current" ]]; then
    echo "ADB state: ${current:-unavailable}"
    state=$current
  fi
  if [[ "$state" == device ]] && timeout 8 adb shell getprop sys.boot_completed | grep -q '^1'; then
    break
  fi
  sleep 3
done
echo "Android boot complete. Building the x86_64 release APK."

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

echo "APK built. Installing the app and starting the field exercise."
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
