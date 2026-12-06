# model-call status line for Claude Code on Windows
# Shows which tools / skills / MCP / subagents / hooks the current turn used, plus the tool in flight.
# Install:
#   irm https://raw.githubusercontent.com/ayii0111/model-call-statusline-win/main/install.ps1 | iex
# or download, review, then run:
#   irm https://raw.githubusercontent.com/ayii0111/model-call-statusline-win/main/install.ps1 -OutFile install.ps1
#   .\install.ps1
# Re-running it updates everything.
# (kept ASCII-only so Windows PowerShell 5.1 reads it correctly with or without a BOM)
#
# What it does:
#   1. installs the two mods (model-call, stream-tap) from this repo's marketplace
#   2. downloads jq.exe (Git for Windows has none) to ~/.claude/statusline-model-call/bin/
#   3. runs scripts/setup.sh in Git Bash: scripts, config.sh (only if absent), statusLine,
#      /model-call-expand. Works side by side with buty-statusline-win (shared statusline wrapper).

& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $Name = 'model-call-statusline'
    $Market = 'model-call-statusline-win'
    $Source = 'ayii0111/model-call-statusline-win'
    $Plugins = @('model-call', 'stream-tap')
    $MacMarket = 'plugins-hybrid'   # the macOS version
    $ClaudeDir = Join-Path $HOME '.claude'
    $ToolDir = Join-Path $ClaudeDir 'statusline-model-call'
    $JqUrl = 'https://github.com/jqlang/jq/releases/latest/download'
    $JqAsset = 'jq-windows-amd64.exe'

    function Invoke-Claude {
        $out = & claude @args 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0) { throw "[$Name] claude $($args -join ' ') failed:`n$out" }
        $out
    }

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

    Write-Host "Installing $Name ..." -ForegroundColor Cyan
    if ($env:OS -ne 'Windows_NT') { throw "[$Name] this is the Windows version; on macOS use model-call@$MacMarket" }
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { throw "[$Name] claude not found; install Claude Code first" }
    $Bash = Find-GitBash
    if (-not $Bash) { throw "[$Name] Git Bash not found; install Git for Windows (Claude Code needs it too)" }

    # ---- 1. mods ----
    $markets = Invoke-Claude plugin marketplace list
    if ($markets -match "(?m)\b$([regex]::Escape($Market))\s*$") {
        [void](Invoke-Claude plugin marketplace update $Market)
        Write-Host "  + marketplace updated: $Market" -ForegroundColor Green
    } else {
        [void](Invoke-Claude plugin marketplace add $Source)
        Write-Host "  + marketplace added: $Source" -ForegroundColor Green
    }
    $installed = Invoke-Claude plugin list
    foreach ($p in $Plugins) {
        $id = "$p@$Market"
        if ($installed -match [regex]::Escape($id)) {
            [void](Invoke-Claude plugin update $id)
            Write-Host "  + mod updated: $id" -ForegroundColor Green
        } else {
            [void](Invoke-Claude plugin install $id --scope user)
            Write-Host "  + mod installed: $id" -ForegroundColor Green
        }
        if ($installed -match "\b$([regex]::Escape($p))@(?!$([regex]::Escape($Market))\b)") {
            Write-Warning "[$Name] the macOS version of $p is also installed; remove it: claude plugin uninstall $p@$MacMarket"
        }
    }

    # The marketplace clone holds the whole repo, including statusline/ and scripts/.
    $setup = Join-Path $ClaudeDir "plugins\marketplaces\$Market\scripts\setup.sh"
    if (-not (Test-Path -LiteralPath $setup)) { throw "[$Name] marketplace clone not found: $setup" }

    # ---- 2. jq ----
    $binDir = Join-Path $ToolDir 'bin'
    $jq = Join-Path $binDir 'jq.exe'
    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    $tmp = "$jq.download"
    Invoke-WebRequest -Uri "$JqUrl/$JqAsset" -OutFile $tmp -UseBasicParsing
    $sums = (Invoke-WebRequest -Uri "$JqUrl/sha256sum.txt" -UseBasicParsing).Content
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
    $line = ($sums -split "`n") | Where-Object { $_ -match "\s\*?$([regex]::Escape($JqAsset))\s*$" } | Select-Object -First 1
    if (-not $line) { Remove-Item -LiteralPath $tmp -Force; throw "[$Name] no checksum for $JqAsset" }
    if (($line -split '\s+')[0].ToLower() -ne (Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash.ToLower()) {
        Remove-Item -LiteralPath $tmp -Force; throw "[$Name] jq checksum mismatch"
    }
    Move-Item -LiteralPath $tmp -Destination $jq -Force
    Write-Host "  + jq: $jq" -ForegroundColor Green

    # ---- 3. scripts, config, statusLine, /model-call-expand (Git Bash) ----
    & $Bash $setup.Replace('\', '/') install
    if ($LASTEXITCODE -ne 0) { throw "[$Name] setup.sh install failed" }

    Write-Host "Done! Restart Claude Code." -ForegroundColor Cyan
    Write-Host "settings.json was backed up to settings.json.bak-statusline-model-call"
    Write-Host "Uninstall: irm https://raw.githubusercontent.com/$Source/main/uninstall.ps1 | iex"
}
