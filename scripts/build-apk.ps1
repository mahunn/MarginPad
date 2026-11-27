$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

$JavaHome = "E:\Programs\Android Studio\jbr"
if (-not (Test-Path "$JavaHome\bin\javac.exe")) {
    throw "JDK not found at $JavaHome"
}
$env:JAVA_HOME = $JavaHome
$env:PATH = "$JavaHome\bin;$env:PATH"

$SdkRoot = "$env:LOCALAPPDATA\Android\Sdk"
$BuildTools = "$SdkRoot\build-tools\36.0.0"
$PlatformJar = "$SdkRoot\platforms\android-37.0\android.jar"

$Aapt2 = "$BuildTools\aapt2.exe"
$D8 = "$BuildTools\d8.bat"
$ZipAlign = "$BuildTools\zipalign.exe"
$ApkSigner = "$BuildTools\apksigner.bat"
$Javac = "$JavaHome\bin\javac.exe"
$Keytool = "$JavaHome\bin\keytool.exe"

Write-Host "[1/7] Building MarginPad v2 web bundle..." -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw "Vite build failed." }

$ApkSrc = "$ProjectRoot\android-apk"
$BuildDir = "$ApkSrc\build"
if (Test-Path $BuildDir) {
    Remove-Item -Recurse -Force $BuildDir
}
New-Item -ItemType Directory -Force -Path "$BuildDir\compiled_res" | Out-Null
New-Item -ItemType Directory -Force -Path "$BuildDir\gen" | Out-Null
New-Item -ItemType Directory -Force -Path "$BuildDir\classes" | Out-Null
New-Item -ItemType Directory -Force -Path "$BuildDir\dex" | Out-Null
New-Item -ItemType Directory -Force -Path "$BuildDir\assets\www" | Out-Null

Write-Host "[2/7] Staging web assets into APK assets/www..." -ForegroundColor Cyan
Copy-Item -Path "$ProjectRoot\dist\*" -Destination "$BuildDir\assets\www" -Recurse -Force

Write-Host "[3/7] Compiling & linking Android resources with aapt2..." -ForegroundColor Cyan
& $Aapt2 compile --dir "$ApkSrc\res" -o "$BuildDir\compiled_res\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed." }

& $Aapt2 link `
    -I $PlatformJar `
    --manifest "$ApkSrc\AndroidManifest.xml" `
    --java "$BuildDir\gen" `
    -o "$BuildDir\base.unaligned.apk" `
    "$BuildDir\compiled_res\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed." }

Write-Host "[4/7] Compiling Java sources (MainActivity + R)..." -ForegroundColor Cyan
$JavaFiles = Get-ChildItem -Path "$ApkSrc\java", "$BuildDir\gen" -Recurse -Filter "*.java" | Select-Object -ExpandProperty FullName
& $Javac --release 11 -cp $PlatformJar -d "$BuildDir\classes" $JavaFiles
if ($LASTEXITCODE -ne 0) { throw "javac compilation failed." }

Write-Host "[5/7] Compiling Dalvik bytecode (classes.dex) & packaging POSIX assets..." -ForegroundColor Cyan
$ClassFiles = Get-ChildItem -Path "$BuildDir\classes" -Recurse -Filter "*.class" | Select-Object -ExpandProperty FullName
& $D8 --lib $PlatformJar --min-api 26 --output "$BuildDir\dex" $ClassFiles
if ($LASTEXITCODE -ne 0) { throw "d8 dexing failed." }

& "$JavaHome\bin\jar.exe" -uf "$BuildDir\base.unaligned.apk" -C "$BuildDir\dex" classes.dex
if ($LASTEXITCODE -ne 0) { throw "jar classes.dex update failed." }

# Add assets/ with jar.exe -u0f (uncompressed, strict POSIX forward-slash paths so Android AssetManager opens every file!)
& "$JavaHome\bin\jar.exe" -u0f "$BuildDir\base.unaligned.apk" -C "$BuildDir" assets
if ($LASTEXITCODE -ne 0) { throw "jar assets update failed." }

Write-Host "[6/7] Aligning APK with zipalign..." -ForegroundColor Cyan
& $ZipAlign -f -p 4 "$BuildDir\base.unaligned.apk" "$BuildDir\base.aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "zipalign failed." }

$Keystore = "$ApkSrc\marginpad-release.jks"
if (-not (Test-Path $Keystore)) {
    Write-Host "Generating release keystore..." -ForegroundColor Cyan
    & $Keytool -genkeypair `
        -v `
        -keystore $Keystore `
        -alias marginpad `
        -keyalg RSA `
        -keysize 2048 `
        -validity 10000 `
        -storepass marginpad123 `
        -keypass marginpad123 `
        -dname "CN=MarginPad, OU=Mobile, O=MarginPad, L=Dhaka, S=BD, C=BD"
    if ($LASTEXITCODE -ne 0) { throw "keytool failed." }
}

$OutApk = "$ProjectRoot\MarginPad-v2.apk"
Write-Host "[7/7] Signing APK (v1 + v2 + v3 signatures)..." -ForegroundColor Cyan
& $ApkSigner sign `
    --ks $Keystore `
    --ks-key-alias marginpad `
    --ks-pass pass:marginpad123 `
    --key-pass pass:marginpad123 `
    --out $OutApk `
    "$BuildDir\base.aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner failed." }

& $ApkSigner verify --verbose $OutApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed." }

$ApkInfo = Get-Item $OutApk
$SizeMB = [Math]::Round($ApkInfo.Length / 1MB, 2)
Write-Host "SUCCESS! Built signed APK: $($ApkInfo.FullName) ($SizeMB MB)" -ForegroundColor Green