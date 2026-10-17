#!/usr/bin/env pwsh
$ErrorActionPreference = "Stop"

Write-Host "=== Simulated failure ==="
Write-Host "This script always exits 1 for error-path and untilSuccess testing."
Write-Host "Use it with shell.run untilSuccess to observe the still-failing summary."
exit 1
