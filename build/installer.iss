; Glazecode Windows installer (Inno Setup 6). Built by build/build.ps1, which passes the /D values.
#ifndef AppName
  #define AppName "Glazecode"
#endif
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef ExeName
  #define ExeName "Glazecode.exe"
#endif
#ifndef CliName
  #define CliName "glazecode"
#endif

[Setup]
AppId={#AppId}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppName} contributors
AppPublisherURL={#RepoUrl}
AppSupportURL={#RepoUrl}/issues
AppUpdatesURL={#RepoUrl}/releases
; Per-user install: no admin prompt
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
DisableDirPage=auto
OutputDir={#OutputDir}
OutputBaseFilename={#AppName}-Setup-x64-{#AppVersion}
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\{#ExeName}
UninstallDisplayName={#AppName}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
ChangesEnvironment=yes
ChangesAssociations=yes
CloseApplications=yes

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Shortcuts:"
Name: "contextmenu"; Description: "Add ""Open with {#AppName}"" to the Explorer right-click menu"; GroupDescription: "Integration:"
Name: "addtopath"; Description: "Add ""{#CliName}"" command to PATH"; GroupDescription: "Integration:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#ExeName}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#ExeName}"; Tasks: desktopicon

[Registry]
Root: HKA; Subkey: "Software\Classes\*\shell\{#AppName}"; ValueType: expandsz; ValueName: ""; ValueData: "Open with {#AppName}"; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\*\shell\{#AppName}"; ValueType: expandsz; ValueName: "Icon"; ValueData: "{app}\{#ExeName}"; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\*\shell\{#AppName}\command"; ValueType: expandsz; ValueName: ""; ValueData: """{app}\{#ExeName}"" ""%1"""; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\directory\shell\{#AppName}"; ValueType: expandsz; ValueName: ""; ValueData: "Open with {#AppName}"; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\directory\shell\{#AppName}"; ValueType: expandsz; ValueName: "Icon"; ValueData: "{app}\{#ExeName}"; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\directory\shell\{#AppName}\command"; ValueType: expandsz; ValueName: ""; ValueData: """{app}\{#ExeName}"" ""%V"""; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\directory\background\shell\{#AppName}"; ValueType: expandsz; ValueName: ""; ValueData: "Open with {#AppName}"; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\directory\background\shell\{#AppName}"; ValueType: expandsz; ValueName: "Icon"; ValueData: "{app}\{#ExeName}"; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\directory\background\shell\{#AppName}\command"; ValueType: expandsz; ValueName: ""; ValueData: """{app}\{#ExeName}"" ""%V"""; Tasks: contextmenu
Root: HKCU; Subkey: "Environment"; ValueType: expandsz; ValueName: "Path"; ValueData: "{olddata};{app}\bin"; Tasks: addtopath; Check: NeedsAddPath(ExpandConstant('{app}\bin'))

[Run]
Filename: "{app}\{#ExeName}"; Description: "Launch {#AppName}"; Flags: nowait postinstall skipifsilent
; Self-update (started by the app with /UPDATE): reopen the app when done
Filename: "{app}\{#ExeName}"; Flags: nowait runasoriginaluser; Check: IsSelfUpdate

[Code]
function IsSelfUpdate: Boolean;
begin
  Result := WizardSilent and (Pos('/UPDATE', Uppercase(GetCmdTail)) > 0);
end;

function NeedsAddPath(Dir: string): Boolean;
var
  Paths: string;
begin
  if not RegQueryStringValue(HKEY_CURRENT_USER, 'Environment', 'Path', Paths) then
  begin
    Result := True;
    exit;
  end;
  Result := Pos(';' + Uppercase(Dir) + ';', ';' + Uppercase(Paths) + ';') = 0;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Paths, Dir: string;
  P: Integer;
begin
  if CurUninstallStep <> usPostUninstall then exit;
  if not RegQueryStringValue(HKEY_CURRENT_USER, 'Environment', 'Path', Paths) then exit;
  Dir := ExpandConstant('{app}\bin');
  P := Pos(';' + Uppercase(Dir), Uppercase(Paths));
  if P > 0 then
  begin
    Delete(Paths, P, Length(Dir) + 1);
    RegWriteExpandStringValue(HKEY_CURRENT_USER, 'Environment', 'Path', Paths);
  end;
end;
