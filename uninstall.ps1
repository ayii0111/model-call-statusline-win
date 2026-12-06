# model-call status line for Claude Code on Windows - uninstall
#   irm https://raw.githubusercontent.com/ayii0111/model-call-statusline-win/main/uninstall.ps1 | iex
# Removes the statusLine entry (or only this tool's row in a shared wrapper), /model-call-expand,
# the scripts and the two mods. ~/.claude/statusline-model-call/config.sh is yours and is kept.
# (kept ASCII-only so Windows PowerShell 5.1 reads it correctly with or without a BOM)

& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $Name = 'model-call-statusline'
    $Market = 'model-call-statusline-win'
    $Source = 'ayii0111/model-call-statusline-win'
    $Plugins = @('model-call', 'stream-tap')
    $ClaudeDir = Join-Path $HOME '.claude'
    $ToolDir = Join-Path $ClaudeDir 'statusline-model-call'

    function Find-GitBash {
        $cands = @()
        if ($env:CLAUDE_CODE_GIT_BASH_PATH) { $cands += $env:CLAUDE_CODE_GIT_BASH_PATH }
        $git = Get-Command git.exe -ErrorAction SilentlyContinue
        if ($git) {
            $d = Split-Path $git.Source
            foreach ($up in @('..', '..\..')) { $cands += Join-Path $d "$up\bin\bash.exe" }
        }
        $cands += "$env:ProgramFiles\Git\bin\bash.exe", "$env:LOCALAPPDATA\Programs\Git\bin\bash.exe"
        foreach ($c in $cands) { if ($c -and (Test-Path -LiteralPath $c)) { return (Resolve-Path -LiteralPath $c).Path } }
        $null
    }

    Write-Host "Uninstalling $Name ..." -ForegroundColor Cyan

    # ---- statusLine, /model-call-expand, scripts (needs jq from bin\: do this before removing it) ----
    $Bash = Find-GitBash
    $hasJq = (Test-Path -LiteralPath (Join-Path $ToolDir 'bin\jq.exe')) -or (Get-Command jq -ErrorAction SilentlyContinue)
    if ($Bash -and $hasJq) {
        $setup = Join-Path $ClaudeDir "plugins\marketplaces\$Market\scripts\setup.sh"
        $tmpDir = $null
        if (-not (Test-Path -LiteralPath $setup)) {
            $tmpDir = Join-Path ([IO.Path]::GetTempPath()) ("$Name-" + [guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory -Force -Path (Join-Path $tmpDir 'scripts') | Out-Null
            $setup = Join-Path $tmpDir 'scripts\setup.sh'
            Invoke-WebRequest -Uri "https://raw.githubusercontent.com/$Source/main/scripts/setup.sh" -OutFile $setup -UseBasicParsing
        }
        & $Bash $setup.Replace('\', '/') uninstall
        if ($LASTEXITCODE -ne 0) { Write-Warning "[$Name] setup.sh uninstall failed; check statusLine in $ClaudeDir\settings.json" }
        if ($tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
    } else {
        Write-Warning "[$Name] Git Bash or jq not found; statusLine in settings.json was left as is"
    }
    Remove-Item -LiteralPath (Join-Path $ToolDir 'bin') -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $ToolDir) {
        if (@(Get-ChildItem -LiteralPath $ToolDir -Force).Count -eq 0) {
            Remove-Item -LiteralPath $ToolDir -Force
        } else {
            Write-Host "  = kept $ToolDir (your config.sh)"
        }
    }

    # ---- mods and marketplace ----
    if (Get-Command claude -ErrorAction SilentlyContinue) {
        $installed = & claude plugin list 2>&1 | Out-String
        foreach ($p in $Plugins) {
            $id = "$p@$Market"
            if ($installed -match [regex]::Escape($id)) {
                $out = & claude plugin uninstall $id 2>&1 | Out-String
                if ($LASTEXITCODE -ne 0) { throw "[$Name] claude plugin uninstall $id failed:`n$out" }
                Write-Host "  - mod removed: $id" -ForegroundColor Green
            }
        }
        $markets = & claude plugin marketplace list 2>&1 | Out-String
        if ($markets -match "(?m)\b$([regex]::Escape($Market))\s*$") {
            $out = & claude plugin marketplace remove $Market 2>&1 | Out-String
            if ($LASTEXITCODE -ne 0) { throw "[$Name] claude plugin marketplace remove failed:`n$out" }
            Write-Host "  - marketplace removed: $Market" -ForegroundColor Green
        }
    }
    Write-Host "$Name has been uninstalled. Restart Claude Code." -ForegroundColor Cyan
}
