const { withAppBuildGradle } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Config plugin to set up Android release signing.
 *
 * - Copies release.keystore from project root into android/app/
 * - Adds release signingConfig to build.gradle
 * - Points the release buildType to use it
 */
const withReleaseSigning = (config, options = {}) => {
    const {
        storeFile = 'release.keystore',
        keyAlias = 'happy-release',
        storePassword = 'changeme123',
        keyPassword = 'changeme123',
    } = options;

    return withAppBuildGradle(config, (gradleConfig) => {
        const projectRoot = gradleConfig.modRequest.projectRoot;
        const keystoreSrc = path.join(projectRoot, storeFile);
        const keystoreDst = path.join(projectRoot, 'android', 'app', storeFile);

        // Copy keystore into android/app/ if it exists at project root
        if (fs.existsSync(keystoreSrc)) {
            fs.copyFileSync(keystoreSrc, keystoreDst);
            console.log(`✅ Release signing: copied ${storeFile} to android/app/`);
        } else {
            console.warn(`⚠️  Release signing: ${storeFile} not found at project root, skipping`);
            return gradleConfig;
        }

        let contents = gradleConfig.modResults.contents;

        // Skip if already configured
        if (contents.includes('signingConfigs.release')) {
            return gradleConfig;
        }

        // 1. Add release signing config block after debug block
        contents = contents.replace(
            [
                `    signingConfigs {`,
                `        debug {`,
                `            storeFile file('debug.keystore')`,
                `            storePassword 'android'`,
                `            keyAlias 'androiddebugkey'`,
                `            keyPassword 'android'`,
                `        }`,
                `    }`,
            ].join('\n'),
            [
                `    signingConfigs {`,
                `        debug {`,
                `            storeFile file('debug.keystore')`,
                `            storePassword 'android'`,
                `            keyAlias 'androiddebugkey'`,
                `            keyPassword 'android'`,
                `        }`,
                `        release {`,
                `            storeFile file('${storeFile}')`,
                `            storePassword '${storePassword}'`,
                `            keyAlias '${keyAlias}'`,
                `            keyPassword '${keyPassword}'`,
                `        }`,
                `    }`,
            ].join('\n')
        );

        // 2. Point release buildType to release signingConfig
        contents = contents.replace(
            `            // Caution! In production, you need to generate your own keystore file.\n` +
            `            // see https://reactnative.dev/docs/signed-apk-android.\n` +
            `            signingConfig signingConfigs.debug`,
            `            signingConfig signingConfigs.release`
        );

        gradleConfig.modResults.contents = contents;
        console.log('✅ Release signing: configured release signingConfig in build.gradle');

        return gradleConfig;
    });
};

module.exports = withReleaseSigning;
