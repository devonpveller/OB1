# lab-secrets-guard.ps1 - rw-lab-mask-wbrole fix round 2: the static guard over the lab runners, built on PowerShell's own PARSER, not on text patterns.
# Dot-sourced by lab-secrets.test.ps1. Get-LabGuardHits walks the AST of a script and returns every statement that
#   - writes a file: any file redirection (whatever its target expression), any command (aliases resolved) that can write a file
#     (Out-File, Set-Content, Add-Content, Tee-Object, Export-*, Start-Transcript, Copy-Item, Move-Item, Rename-Item, Compress-Archive, Expand-Archive,
#     New-Item with -Value, Start-Process with -RedirectStandardOutput/-RedirectStandardError, Invoke-WebRequest / Invoke-RestMethod with -OutFile,
#     `docker` / `Dk` `cp` whose DESTINATION is a host path, any `docker` run through a splat), any .NET member call that writes a file
#     (System.IO.File / FileInfo / FileStream / StreamWriter / BinaryWriter members other than the read-only ones; CopyTo / MoveTo / AppendText /
#     CreateText / OpenWrite on any object), and `New-Object` / `::new` of a stream or writer type;
#   - makes a random value: Get-Random, Get-SecureRandom, New-Guid, [guid]::NewGuid, any RandomNumberGenerator / RNGCryptoServiceProvider / System.Random
#     / Membership.GeneratePassword call or New-Object, whatever the variable is called.
# Each hit is { File; Kind; Text } where Text is the enclosing statement, whitespace collapsed. The caller applies DENY BY DEFAULT: a hit must be matched by an
# exact allow-list entry (file + Text + expected count + reason). What the parser cannot see is listed in the test plan (code built from strings, a command named
# by an expression, scripts run inside containers, a container writing into a bind mount).

function Get-LabGuardNormalText([string]$t) { return (($t -replace '\s+', ' ').Trim()) }

function Resolve-LabGuardCommand([string]$Name) {
  if (-not $Name) { return '' }
  $a = Get-Alias -Name $Name -ErrorAction SilentlyContinue
  if ($a) { return [string]$a.Definition }
  return $Name
}

function Get-LabGuardHits([string]$Path, [hashtable]$KnownFunctions = @{}) {
  $tokens = $null; $errs = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$errs)
  if ($errs -and $errs.Count) { throw "the guard could not parse ${Path}: $($errs[0].Message)" }
  $file = [System.IO.Path]::GetFileName($Path)
  $hits = New-Object System.Collections.ArrayList
  function Add-Hit($node, [string]$kind) {
    # the enclosing statement at BLOCK level: climb from the node, remembering the last real statement (a command is itself a statement in the
    # AST, so it is skipped), and stop when the parent is a statement block / named block; an assignment is therefore taken whole, `$x = ... | Get-Random ...`
    $s = $null; $c = $node
    while ($c) {
      if ($c -is [System.Management.Automation.Language.StatementAst] -and $c -isnot [System.Management.Automation.Language.CommandBaseAst]) { $s = $c }
      $par = $c.Parent
      if ($s -and ($par -is [System.Management.Automation.Language.StatementBlockAst] -or $par -is [System.Management.Automation.Language.NamedBlockAst])) { break }
      $c = $par
    }
    if (-not $s) { $s = $node }
    [void]$hits.Add(@{ File = $file; Kind = $kind; Text = (Get-LabGuardNormalText $s.Extent.Text) })
  }
  $readOnlyIo = '^(ReadAll|ReadLines|Exists|GetLastWrite|GetCreation|GetAttributes|GetLength|Open[Rr]ead|GetFiles|GetDirectories|EnumerateFiles|EnumerateDirectories|CreateDirectory|Delete|GetFullPath|GetFileName|GetDirectoryName|GetTempPath|Combine|GetExtension|GetFileNameWithoutExtension|ReadAllBytes|SetAttributes|GetRandomFileName)'
  $ioTypes = '(^|\.)(File|FileInfo|FileStream|StreamWriter|BinaryWriter|TextWriter|FileSystem)$'
  $randTypes = '(^|\.)(Random|RandomNumberGenerator|RNGCryptoServiceProvider|Membership|SecureRandom)$'
  $writeCmds = '^(Out-File|Set-Content|Add-Content|Tee-Object|Start-Transcript|Copy-Item|Move-Item|Rename-Item|Compress-Archive|Expand-Archive|Export-[A-Za-z]+|Set-Item)$'
  $found = $ast.FindAll([Func[System.Management.Automation.Language.Ast, bool]]{ param($n) $true }, $true)
  foreach ($n in $found) {
    if ($n -is [System.Management.Automation.Language.FileRedirectionAst]) {
      $t = $n.Location; $tt = if ($t) { $t.Extent.Text } else { '' }
      if ($tt -ne '$null') { Add-Hit $n 'redirect' }
      continue
    }
    if ($n -is [System.Management.Automation.Language.CommandAst]) {
      $name = Resolve-LabGuardCommand ([string]$n.GetCommandName())
      $els = @($n.CommandElements)
      $paramNames = @($els | Where-Object { $_ -is [System.Management.Automation.Language.CommandParameterAst] } | ForEach-Object { $_.ParameterName })
      if ($name -match $writeCmds) { Add-Hit $n 'write-command' }
      if ($name -eq 'New-Item' -and ($paramNames -contains 'Value')) { Add-Hit $n 'write-command' }
      if ($name -eq 'Start-Process' -and (@($paramNames | Where-Object { $_ -like 'Redirect*' }).Count)) { Add-Hit $n 'write-command' }
      if ($name -match '^Invoke-(WebRequest|RestMethod)$' -and ($paramNames -contains 'OutFile')) { Add-Hit $n 'write-command' }
      if ($name -match '^(Get-Random|Get-SecureRandom|New-Guid)$') { Add-Hit $n 'random' }
      if ($name -eq 'New-Object') {
        $ta = @($els | Where-Object { $_ -is [System.Management.Automation.Language.StringConstantExpressionAst] -or $_ -is [System.Management.Automation.Language.ExpandableStringExpressionAst] } | ForEach-Object { $_.Extent.Text.Trim("'", '"') })
        foreach ($t in $ta) {
          if ($t -match $randTypes -or $t -match '(^|\.)Guid$') { Add-Hit $n 'random' }
          if ($t -match $ioTypes -and $t -notmatch 'FileSystem') { Add-Hit $n 'write-dotnet' }
        }
      }
      # A NATIVE program (not a Verb-Noun cmdlet/function style name, not a function the closure defines, not a keyword): DENY BY DEFAULT, unless it is one of a
      # short list judged not to write files - git with a read-only subcommand, docker with a read-only subcommand. cmd / cmd.exe always count.
      # (a command named by an expression, `& $x`, has no static name: a stated limit)
      if ($name -and $name -notmatch '^[A-Za-z]+-[A-Za-z0-9]+$' -and -not $KnownFunctions.ContainsKey($name) -and $name -ne 'Dk') {
        $leaf = ($name -replace '\.exe$', '')
        $sub = ''
        $skipNext = $false
        foreach ($el in @($els | Select-Object -Skip 1)) {
          if ($skipNext) { $skipNext = $false; continue }
          if ($el -is [System.Management.Automation.Language.CommandParameterAst]) { if ($el.ParameterName -in @('C', 'c', 'git-dir', 'work-tree')) { $skipNext = $true }; continue }
          if ($el -is [System.Management.Automation.Language.VariableExpressionAst] -and $el.Splatted) { continue }
          $sub = $el.Extent.Text.Trim("'", '"'); break
        }
        $okGit = @('rev-parse', 'show', 'status', 'diff', 'log', 'ls-files', 'ls-tree', 'cat-file', 'merge-base', 'describe')
        $okDocker = @('ps', 'inspect', 'logs', 'images', 'image', 'network', 'volume', 'version', 'info', 'port', 'top', 'stats', 'history', 'exec', 'ls', 'pull')
        $judged = ($leaf -eq 'git' -and $sub -in $okGit) -or ($leaf -eq 'docker' -and $sub -in $okDocker -and $sub -ne '')
        if ($leaf -in @('cmd')) { $judged = $false }
        if (-not $judged) { Add-Hit $n 'native' }
      }
      if ($name -in @('docker', 'Dk')) {
        $pos = @($els | Select-Object -Skip 1 | Where-Object { $_ -isnot [System.Management.Automation.Language.CommandParameterAst] })
        $splat = @($els | Where-Object { $_ -is [System.Management.Automation.Language.VariableExpressionAst] -and $_.Splatted })
        if ($splat.Count -and $name -eq 'docker') { Add-Hit $n 'docker-splat' }
        $iCp = -1; for ($i = 0; $i -lt $pos.Count; $i++) { if ($pos[$i].Extent.Text -eq 'cp') { $iCp = $i; break } }
        if ($iCp -ge 0) {
          $args2 = @($pos | Select-Object -Skip ($iCp + 1))
          if ($args2.Count -ge 2) {
            $dest = $args2[$args2.Count - 1].Extent.Text
            # a container destination reads  "<name>:/path"  /  "${name}:/path"  /  "$($x):/path"; anything else is a host path
            if ($dest -notmatch '^["'']?(\$\{[^}]+\}|\$\([^)]*\)|\$[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9_.-]{2,}):[/~A-Za-z]') { Add-Hit $n 'docker-cp-host' }
          } else { Add-Hit $n 'docker-cp-host' }
        }
      }
      continue
    }
    if ($n -is [System.Management.Automation.Language.InvokeMemberExpressionAst]) {
      $mem = $n.Member.Extent.Text
      $te = $n.Expression
      if ($te -is [System.Management.Automation.Language.TypeExpressionAst]) {
        $tn = $te.TypeName.FullName
        if ($n.Static) {
          if ($tn -match '(^|\.)Guid$' -and $mem -eq 'NewGuid') { Add-Hit $n 'random' }
          if ($tn -match $randTypes) { Add-Hit $n 'random' }
          if ($tn -match $ioTypes -and $mem -notmatch $readOnlyIo) { Add-Hit $n 'write-dotnet' }
        }
        if ($mem -eq 'new' -and $tn -match $ioTypes -and $tn -notmatch 'FileSystem') { Add-Hit $n 'write-dotnet' }
        if ($mem -eq 'new' -and ($tn -match $randTypes)) { Add-Hit $n 'random' }
      } else {
        if ($mem -match '^(CopyTo|MoveTo|AppendText|CreateText|OpenWrite|WriteAllText|WriteAllLines|WriteAllBytes|AppendAllText|AppendAllLines|CopyToAsync)$') { Add-Hit $n 'write-dotnet' }
      }
    }
  }
  return $hits.ToArray()
}

# Every script a script dot-sources, followed to helpers of helpers. A dot-source is resolved statically: `. (Join-Path $PSScriptRoot 'x.ps1')`, or Join-Path with a
# variable assigned `$PSScriptRoot` in the same file, or a plain string path. Anything else (or a missing file) is a FAILURE of its own. Returns
# @{ Files = @(paths, root first); Failures = @(text); Functions = @{ name = 1 } } and parses each file once.
function Get-LabGuardClosure([string[]]$Roots) {
  $files = New-Object System.Collections.ArrayList; $fail = New-Object System.Collections.ArrayList; $funcs = @{}
  $queue = New-Object System.Collections.Queue
  foreach ($r in $Roots) { $queue.Enqueue([System.IO.Path]::GetFullPath($r)) }
  $seen = @{}
  while ($queue.Count) {
    $p = $queue.Dequeue()
    if ($seen.ContainsKey($p.ToLower())) { continue }
    $seen[$p.ToLower()] = 1; [void]$files.Add($p)
    $tokens = $null; $errs = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$tokens, [ref]$errs)
    if ($errs -and $errs.Count) { [void]$fail.Add("could not parse ${p}: $($errs[0].Message)"); continue }
    foreach ($fd in $ast.FindAll([Func[System.Management.Automation.Language.Ast, bool]]{ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) { $funcs[$fd.Name] = 1 }
    $rootVars = @{ 'PSScriptRoot' = 1 }
    foreach ($as in $ast.FindAll([Func[System.Management.Automation.Language.Ast, bool]]{ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] }, $true)) {
      if ($as.Left -is [System.Management.Automation.Language.VariableExpressionAst] -and $as.Right.Extent.Text -eq '$PSScriptRoot') { $rootVars[$as.Left.VariablePath.UserPath] = 1 }
    }
    $dir = Split-Path -Parent $p
    foreach ($c in $ast.FindAll([Func[System.Management.Automation.Language.Ast, bool]]{ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true)) {
      if ($c.InvocationOperator -ne [System.Management.Automation.Language.TokenKind]::Dot) { continue }
      $e = $c.CommandElements[0]; $target = $null
      if ($e -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $target = $e.Value }
      elseif ($e -is [System.Management.Automation.Language.ParenExpressionAst]) {
        $inner = @($e.Pipeline.PipelineElements)
        if ($inner.Count -eq 1 -and $inner[0] -is [System.Management.Automation.Language.CommandExpressionAst]) { $ex = $inner[0].Expression } else { $ex = $null }
        $jc = if ($inner.Count -eq 1 -and $inner[0] -is [System.Management.Automation.Language.CommandAst]) { $inner[0] } else { $null }
        if ($jc -and $jc.GetCommandName() -eq 'Join-Path' -and $jc.CommandElements.Count -eq 3) {
          $a1 = $jc.CommandElements[1]; $a2 = $jc.CommandElements[2]
          if ($a1 -is [System.Management.Automation.Language.VariableExpressionAst] -and $rootVars.ContainsKey($a1.VariablePath.UserPath) -and $a2 -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $target = Join-Path $dir $a2.Value }
        }
      }
      if (-not $target) { [void]$fail.Add("unresolved dot-source in $([System.IO.Path]::GetFileName($p)): $(Get-LabGuardNormalText $c.Extent.Text)"); continue }
      if (-not [System.IO.Path]::IsPathRooted($target)) { $target = Join-Path $dir $target }
      if (-not (Test-Path -LiteralPath $target)) { [void]$fail.Add("dot-sourced file not found in $([System.IO.Path]::GetFileName($p)): $target"); continue }
      $queue.Enqueue([System.IO.Path]::GetFullPath($target))
    }
  }
  return @{ Files = $files.ToArray(); Failures = $fail.ToArray(); Functions = $funcs }
}
