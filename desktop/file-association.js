'use strict';
/**
 * Safecloud Desktop — File association handler
 *
 * Registers .safecloud as a file type on each platform so double-clicking
 * an archive opens the Console. Also handles the launch-with-file-arg case.
 *
 * @module desktop/file-association
 */

var fs = require('fs');
var path = require('path');
var child_process = require('child_process');
var os = require('os');

var FileAssociation = {};

/**
 * Register .safecloud file association on the current OS.
 * @param {string} binaryPath - absolute path to the safecloud binary
 */
FileAssociation.register = function (binaryPath) {
    binaryPath = binaryPath || process.execPath;
    var platform = process.platform;

    if (platform === 'darwin') {
        FileAssociation._registerMacOS(binaryPath);
    } else if (platform === 'win32') {
        FileAssociation._registerWindows(binaryPath);
    } else {
        FileAssociation._registerLinux(binaryPath);
    }
};

/**
 * Remove .safecloud file association.
 */
FileAssociation.unregister = function () {
    var platform = process.platform;

    if (platform === 'darwin') {
        FileAssociation._unregisterMacOS();
    } else if (platform === 'win32') {
        FileAssociation._unregisterWindows();
    } else {
        FileAssociation._unregisterLinux();
    }
};

/**
 * Handle a .safecloud file opened via double-click or CLI arg.
 * Returns the URL path to open in the browser.
 *
 * @param {string} filePath - path to the .safecloud file
 * @returns {string} URL path for the Console (e.g. /archive?path=...)
 */
FileAssociation.handleOpen = function (filePath) {
    filePath = path.resolve(filePath);

    if (!fs.existsSync(filePath)) {
        throw new Error('File not found: ' + filePath);
    }

    var ext = path.extname(filePath).toLowerCase();
    if (ext !== '.safecloud') {
        throw new Error('Not a .safecloud file: ' + filePath);
    }

    return '/archive?path=' + encodeURIComponent(filePath);
};

/**
 * Check CLI args for a .safecloud file to open.
 * @returns {string|null} filePath if found, null otherwise
 */
FileAssociation.checkArgs = function () {
    var args = process.argv.slice(2);
    for (var i = 0; i < args.length; i++) {
        if (args[i].endsWith('.safecloud') && !args[i].startsWith('-')) {
            return args[i];
        }
    }
    return null;
};

// ─── macOS ───────────────────────────────────────────────────────────────────

FileAssociation._registerMacOS = function (binaryPath) {
    // Write a LaunchServices handler plist
    // macOS uses UTI declarations in the app bundle's Info.plist.
    // For a standalone binary (not an .app bundle), we use duti or
    // lsregister to associate the file type.
    var plistContent = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0">',
        '<dict>',
        '  <key>CFBundleDocumentTypes</key>',
        '  <array>',
        '    <dict>',
        '      <key>CFBundleTypeExtensions</key>',
        '      <array><string>safecloud</string></array>',
        '      <key>CFBundleTypeName</key>',
        '      <string>Safecloud Archive</string>',
        '      <key>CFBundleTypeRole</key>',
        '      <string>Viewer</string>',
        '      <key>LSHandlerContentType</key>',
        '      <string>com.safebots.safecloud</string>',
        '    </dict>',
        '  </array>',
        '  <key>UTExportedTypeDeclarations</key>',
        '  <array>',
        '    <dict>',
        '      <key>UTTypeConformsTo</key>',
        '      <array><string>public.data</string></array>',
        '      <key>UTTypeDescription</key>',
        '      <string>Safecloud Encrypted Archive</string>',
        '      <key>UTTypeIdentifier</key>',
        '      <string>com.safebots.safecloud</string>',
        '      <key>UTTypeTagSpecification</key>',
        '      <dict>',
        '        <key>public.filename-extension</key>',
        '        <array><string>safecloud</string></array>',
        '      </dict>',
        '    </dict>',
        '  </array>',
        '</dict>',
        '</plist>'
    ].join('\n');

    var configDir = path.join(os.homedir(), '.safecloud');
    if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
    }

    var plistPath = path.join(configDir, 'com.safebots.safecloud.plist');
    fs.writeFileSync(plistPath, plistContent);

    // Also write a handler script that the system can call
    var handlerScript = '#!/bin/bash\nexec "' + binaryPath + '" "$@"\n';
    var handlerPath = path.join(configDir, 'safecloud-open');
    fs.writeFileSync(handlerPath, handlerScript, { mode: 0o755 });

    // Try to register with lsregister if available
    try {
        child_process.execSync(
            '/System/Library/Frameworks/CoreServices.framework/Frameworks/' +
            'LaunchServices.framework/Support/lsregister -f "' + configDir + '"',
            { stdio: 'ignore' }
        );
    } catch (e) {
        // lsregister may not work for non-bundle binaries; that's okay
    }
};

FileAssociation._unregisterMacOS = function () {
    var configDir = path.join(os.homedir(), '.safecloud');
    var plistPath = path.join(configDir, 'com.safebots.safecloud.plist');
    var handlerPath = path.join(configDir, 'safecloud-open');

    try { fs.unlinkSync(plistPath); } catch (e) {}
    try { fs.unlinkSync(handlerPath); } catch (e) {}
};

// ─── Windows ─────────────────────────────────────────────────────────────────

FileAssociation._registerWindows = function (binaryPath) {
    var commands = [
        'reg add "HKCU\\Software\\Classes\\.safecloud" /ve /d "SafecloudArchive" /f',
        'reg add "HKCU\\Software\\Classes\\SafecloudArchive" /ve /d "Safecloud Encrypted Archive" /f',
        'reg add "HKCU\\Software\\Classes\\SafecloudArchive\\shell\\open\\command" /ve /d "\\"' +
            binaryPath + '\\" \\"%1\\"" /f',
        'reg add "HKCU\\Software\\Classes\\SafecloudArchive\\DefaultIcon" /ve /d "\\"' +
            binaryPath + '\\",0" /f'
    ];

    for (var i = 0; i < commands.length; i++) {
        try {
            child_process.execSync(commands[i], { stdio: 'ignore' });
        } catch (e) {
            // Continue on error — some entries may already exist
        }
    }
};

FileAssociation._unregisterWindows = function () {
    try {
        child_process.execSync(
            'reg delete "HKCU\\Software\\Classes\\.safecloud" /f',
            { stdio: 'ignore' }
        );
        child_process.execSync(
            'reg delete "HKCU\\Software\\Classes\\SafecloudArchive" /f',
            { stdio: 'ignore' }
        );
    } catch (e) {}
};

// ─── Linux ───────────────────────────────────────────────────────────────────

FileAssociation._registerLinux = function (binaryPath) {
    var desktopEntry = [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Safecloud',
        'Comment=Encrypted file sync and backup',
        'Exec=' + binaryPath + ' %f',
        'MimeType=application/x-safecloud;',
        'Terminal=false',
        'Categories=Utility;Security;',
        'Icon=safecloud'
    ].join('\n') + '\n';

    var appsDir = path.join(os.homedir(), '.local', 'share', 'applications');
    if (!fs.existsSync(appsDir)) {
        fs.mkdirSync(appsDir, { recursive: true });
    }

    var desktopPath = path.join(appsDir, 'safecloud.desktop');
    fs.writeFileSync(desktopPath, desktopEntry);

    // Register MIME type
    var mimeXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">',
        '  <mime-type type="application/x-safecloud">',
        '    <comment>Safecloud Encrypted Archive</comment>',
        '    <glob pattern="*.safecloud"/>',
        '  </mime-type>',
        '</mime-info>'
    ].join('\n') + '\n';

    var mimeDir = path.join(os.homedir(), '.local', 'share', 'mime', 'packages');
    if (!fs.existsSync(mimeDir)) {
        fs.mkdirSync(mimeDir, { recursive: true });
    }

    var mimePath = path.join(mimeDir, 'safecloud.xml');
    fs.writeFileSync(mimePath, mimeXml);

    // Update MIME database and set default handler
    try {
        child_process.execSync(
            'update-mime-database ' + path.join(os.homedir(), '.local', 'share', 'mime'),
            { stdio: 'ignore' }
        );
    } catch (e) {}

    try {
        child_process.execSync(
            'xdg-mime default safecloud.desktop application/x-safecloud',
            { stdio: 'ignore' }
        );
    } catch (e) {}
};

FileAssociation._unregisterLinux = function () {
    var desktopPath = path.join(
        os.homedir(), '.local', 'share', 'applications', 'safecloud.desktop'
    );
    var mimePath = path.join(
        os.homedir(), '.local', 'share', 'mime', 'packages', 'safecloud.xml'
    );

    try { fs.unlinkSync(desktopPath); } catch (e) {}
    try { fs.unlinkSync(mimePath); } catch (e) {}

    try {
        child_process.execSync(
            'update-mime-database ' + path.join(os.homedir(), '.local', 'share', 'mime'),
            { stdio: 'ignore' }
        );
    } catch (e) {}
};

module.exports = FileAssociation;
