/**
 * `auth.aeven` namespace dictionaries, and the lookup the screens read them
 * through.
 *
 * The gate runs before the plugin graph, so `ctx.locale` does not exist yet and
 * these screens cannot take the service's `t`. They carry their own dictionary
 * and select a language from the browser instead, by the same primary-subtag
 * rule the locale plugin uses, so the sign-in screen and the application that
 * follows agree on the language a reader sees. An explicit locale preference
 * lives in Host user settings, which only a signed-in reader has — so before
 * sign-in the browser's own languages are the only signal there is.
 * @module
 */

/** Dictionary namespace owned by this surface. */
export const NS = 'auth.aeven'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'mfa.failure': '无法完成此请求，请重试。',
  'mfa.used': '此验证码已使用，请等待身份验证器应用生成新的验证码。',
  'mfa.restart': '重新开始',
  'mfa.recoveryCode': '恢复码',
  'mfa.title': '保护你的账号',
  'mfa.scan': '使用身份验证器应用扫描二维码，然后输入六位验证码。',
  'mfa.manual': '无法扫描？手动输入设置密钥',
  'mfa.code': '身份验证器验证码',
  'mfa.confirm': '继续',
  'mfa.cancel': '取消',
  'mfa.login': '验证你的身份',
  'mfa.loginInfo': '输入身份验证器应用中的验证码以完成登录。',
  'mfa.disable': '关闭双重验证',
  'mfa.disableInfo': '输入身份验证器验证码以关闭这项额外保护。',
  'mfa.error': '请检查验证码后重试。',
  'mfa.expired': '设置或登录已过期，请重新开始。',
  'mfa.limited': '尝试次数过多，请五分钟后重试。',
  'mfa.recovery': '保存恢复码',
  'mfa.recoveryInfo': '双重验证已启用。请妥善保存这些恢复码。无法使用身份验证器时，每个恢复码可使用一次。',
  'mfa.saved': '我已保存恢复码',
  'mfa.copy': '复制恢复码',
  'mfa.copied': '已复制',
  'mfa.loading': '正在准备身份验证器',
  'mfa.useRecovery': '使用恢复码',
  'mfa.useApp': '使用身份验证器验证码',

  'action.ok': '好的',
  'action.continue': '继续',
  'action.back': '返回',
  'action.language': '语言',
  'action.more': '更多选项',
  'install.app': '安装应用',
  'install.title': '把 Æven 添加到主屏幕',
  'install.ios': '点按浏览器的“分享”按钮，然后选择“添加到主屏幕”。',
  'install.android': '打开浏览器菜单（⋮），然后选择“安装应用”或“添加到主屏幕”。',
  'install.ok': '知道了',
  'brand.home': '前往 Æven 主页',
  'action.signIn': '登录',
  'action.signUp': '注册',
  'action.verify': '验证',
  'action.resendCode': '重新发送验证码',
  'action.forgotPassword': '忘记密码？',
  'action.close': '关闭',
  'action.sendCode': '发送验证码',
  'action.setPassword': '设置密码',
  'signIn.title': '登录你的账号',
  'signIn.withEmail': '使用邮箱登录',
  'signIn.withX': '使用 X 登录',
  'signIn.withApple': '使用 Apple 登录',
  'signIn.withGoogle': '使用 Google 登录',
  'signIn.withPasskey': '使用通行密钥登录',
  'action.continuePasskey': '使用通行密钥继续',
  'action.usePassword': '改用密码',
  'passkey.none': '这个邮箱还没有通行密钥。请用邮箱登录，然后在“账户 › 安全”中添加通行密钥。',
  'signIn.altPrompt': '还没有账号？',
  'signUp.title': '创建你的账号',
  'signUp.withEmail': '使用邮箱注册',
  'signUp.withX': '使用 X 注册',
  'signUp.withApple': '使用 Apple 注册',
  'signUp.withGoogle': '使用 Google 注册',
  'signUp.altPrompt': '已经有账号了？',
  'verify.title': '验证你的账号',
  'verify.info': '请输入你刚收到的邮件中的验证码。记得检查垃圾邮件文件夹',
  'forgot.title': '重置你的密码',
  'forgot.info': '输入你账号的邮箱地址，我会给你发送一个重置密码的验证码',
  'reset.title': '输入你的验证码',
  'newPassword.title': '设置新密码',
  'field.name': '你的名字',
  'field.email': '邮箱',
  'field.password': '密码',
  'field.confirmPassword': '确认密码',
  'field.verificationCode': '验证码',
  'field.newPassword': '新密码',
  'field.confirmNewPassword': '确认新密码',
  'field.showPassword': '显示密码',
  'field.hidePassword': '隐藏密码',
  'separator.or': '或',
  'legal.prefix': '继续即表示你同意 Æven 的',
  'legal.terms': '服务条款',
  'legal.and': '与',
  'legal.privacy': '隐私政策',
  'legal.helpCenterLocale': 'cn',
  'modal.emailMissing': '请填写你的邮箱地址',
  'modal.emailInvalid': '请输入有效的邮箱地址',
  'modal.passwordMissing': '请填写你的密码。',
  'modal.passwordRules': '请填写有效的密码。你的密码需要至少 8 个字符，并包含一个数字、一个特殊字符、一个小写字母和一个大写字母',
  'modal.passwordMismatch': '两次输入的密码不一致。请重试',
  'modal.oops': '出错了',
  'modal.oopsExclaim': '出错了！',
  'modal.genericFailure': '很遗憾，某些功能未按预期工作。请稍后重试',
  'modal.accountExists': '账号已存在',
  'modal.accountExistsPassword': '我发现使用该邮箱地址的账号已存在。你可以用密码登录该账号',
  'modal.accountExistsSocial': '我发现使用该邮箱地址的账号已存在。该账号关联了你的某个社交媒体账号，你可以使用该社交媒体账号登录',
  'modal.blocked': '已封锁',
  'modal.tooManyAttempts': '你尝试登录的次数过多。你已被封锁 15 分钟',
  'modal.invalidCredentials': '你输入的邮箱地址或密码似乎不正确',
  'modal.codeMissing': '请输入你刚收到的邮件中的验证码',
  'modal.accountCreated': '账号已创建',
  'modal.accountCreatedBody': '你的账号已成功创建。现在可以用邮箱和密码登录',
  'modal.codeInvalid': '验证码不正确。请检查邮件后重试',
  'modal.codeExpired': '验证码已过期。请重新获取验证码后重试',
  'modal.codeSent': '验证码已发送',
  'modal.codeSentBody': '我已向你的邮箱地址发送了新的验证码',
  'modal.alreadyVerified': '该邮箱地址已经验证过。你可以用邮箱和密码登录',
  'modal.emailNotVerified': '验证你的邮箱',
  'modal.emailNotVerifiedBody': '你的邮箱地址尚未验证。我已向你的邮箱地址发送了新的验证码',
  'modal.resetCodeSent': '请查收邮件',
  'modal.resetCodeSentBody': '如果该邮箱地址有对应的账号，我已向它发送了重置密码的验证码',
  'modal.passwordChanged': '密码已更改',
  'modal.passwordChangedBody': '你的密码已更改。现在可以用新密码登录',
  'modal.tooManyCodeAttempts': '你输入错误验证码的次数过多。请 15 分钟后再试',
  'oauth.failedHeading': '出错了！',
  'oauth.failedBody': '你好，似乎出了点问题。请重试',
  'oauth.signedInHeading': '已登录',
  'oauth.signedInBody': 'Æven 会在你开始登录的窗口中继续。可以关闭此窗口了。',
  'name.title': '你好！',
  'name.prompt': '在我们开始聊天之前，我该怎么称呼你？',
  'name.promptAnonymous': '在我这里你不必匿名 ;)',
  'name.saveFailed': '我无法保存这个名字。请重试',
  'restore.title': '你的账户即将被删除',
  'restore.body': '你的账户和所有数据将于 {date} 被永久删除。恢复后一切将保持原样。',
  'restore.action': '恢复账户',
  'restore.signOut': '退出登录',
  'restore.failed': '无法恢复你的账户。请重试',
  'aiConsent.title': '你的数据与 AI',
  'aiConsent.ownTitle': '由 Æven 回答',
  'aiConsent.own': '我们用你的消息、文件和录音来回答你。模型在我们管理的服务器上运行，其他 AI 公司不会收到这些内容。',
  'aiConsent.providerTitle': '你自己的 AI 账户',
  'aiConsent.provider': '连接 API 密钥，或 ChatGPT、Claude、Grok、GitHub Copilot 订阅后，你发送给它的内容会转到该提供商，并适用其条款。',
  'aiConsent.controlTitle': '随时可以改变主意',
  'aiConsent.control': '在“设置”的账户页面中撤回同意。',
  'aiConsent.agree': '同意并继续',
  'invite.workspace': '{name} 邀请你一起处理“{title}”',
  'invite.chat': '{name} 邀请你加入对话“{title}”',
  'invite.signIn': '使用 {email} 登录即可加入。',
  'invite.signUp': '使用 {email} 创建账号即可加入。',
  'apps.title': '登录 {name}',
  'apps.body': '{name}（{origin}）将获得你的名字和电子邮件地址。',
  'apps.failed': '无法登录此应用。请重试',
  'apps.invalidTitle': '此登录链接无效',
  'apps.invalidBody': '请返回应用，重新登录。',
  'action.cancel': '取消',
} as const

/** English dictionary, key-identical to the Chinese source of truth. */
export const en: Record<AuthAevenKey, string> = {
  'mfa.failure': 'We couldn’t complete this request. Please try again.',
  'mfa.used': 'This code has already been used. Wait for a new code in your authenticator app.',
  'mfa.restart': 'Start again',
  'mfa.recoveryCode': 'Recovery code',
  'mfa.title': 'Protect your account',
  'mfa.scan': 'Scan this QR code with your authenticator app, then enter the six-digit code.',
  'mfa.manual': 'Can’t scan? Enter a setup key instead',
  'mfa.code': 'Authenticator code',
  'mfa.confirm': 'Continue',
  'mfa.cancel': 'Cancel',
  'mfa.login': 'Verify it’s you',
  'mfa.loginInfo': 'Enter the code from your authenticator app to finish signing in.',
  'mfa.disable': 'Turn off two-factor authentication',
  'mfa.disableInfo': 'Enter an authenticator code to turn off this extra protection.',
  'mfa.error': 'Please check your code and try again.',
  'mfa.expired': 'This setup or sign-in has expired. Please start again.',
  'mfa.limited': 'Too many attempts. Please try again in five minutes.',
  'mfa.recovery': 'Save your recovery codes',
  'mfa.recoveryInfo': 'Two-factor authentication is on. Keep these codes somewhere safe. Each code works once if you lose access to your app.',
  'mfa.saved': 'I have saved my recovery codes',
  'mfa.copy': 'Copy recovery codes',
  'mfa.copied': 'Copied',
  'mfa.loading': 'Preparing your authenticator',
  'mfa.useRecovery': 'Use a recovery code',
  'mfa.useApp': 'Use an authenticator code',

  'action.ok': 'Ok',
  'action.continue': 'Continue',
  'action.back': 'Back',
  'action.language': 'Language',
  'action.more': 'More options',
  'install.app': 'Install app',
  'install.title': 'Add Æven to your Home Screen',
  'install.ios': 'Tap your browser\'s Share button, then choose “Add to Home Screen”.',
  'install.android': 'Open your browser\'s menu (⋮), then choose “Install app” or “Add to Home screen”.',
  'install.ok': 'Got it',
  'brand.home': 'Go to the Æven homepage',
  'action.signIn': 'Sign in',
  'action.signUp': 'Sign up',
  'action.verify': 'Verify',
  'action.resendCode': 'Resend code',
  'action.forgotPassword': 'Forgot your password?',
  'action.close': 'Close',
  'action.sendCode': 'Send code',
  'action.setPassword': 'Set password',
  'signIn.title': 'Sign in to your account',
  'signIn.withEmail': 'Sign in with Email',
  'signIn.withX': 'Sign in with X',
  'signIn.withApple': 'Sign in with Apple',
  'signIn.withGoogle': 'Sign in with Google',
  'signIn.withPasskey': 'Sign in with passkey',
  'action.continuePasskey': 'Continue with passkey',
  'action.usePassword': 'Use password instead',
  'passkey.none': 'This email has no passkey yet. Sign in with email, then add one under Account › Security.',
  'signIn.altPrompt': "Don't have an account?",
  'signUp.title': 'Create your account',
  'signUp.withEmail': 'Sign up with Email',
  'signUp.withX': 'Sign up with X',
  'signUp.withApple': 'Sign up with Apple',
  'signUp.withGoogle': 'Sign up with Google',
  'signUp.altPrompt': 'Already have an account?',
  'verify.title': 'Verify your account',
  'verify.info': 'Please enter the verification code from the email you have just received. Make sure to check your spam folder',
  'forgot.title': 'Reset your password',
  'forgot.info': 'Enter the email address of your account and I will send you a code to reset your password',
  'reset.title': 'Enter your code',
  'newPassword.title': 'Set a new password',
  'field.name': 'Your name',
  'field.email': 'Email',
  'field.password': 'Password',
  'field.confirmPassword': 'Confirm password',
  'field.verificationCode': 'Verification code',
  'field.newPassword': 'New password',
  'field.confirmNewPassword': 'Confirm new password',
  'field.showPassword': 'Show password',
  'field.hidePassword': 'Hide password',
  'separator.or': 'or',
  'legal.prefix': "By continuing, you agree to Æven's",
  'legal.terms': 'Terms of Service',
  'legal.and': 'and',
  'legal.privacy': 'Privacy Policy',
  'legal.helpCenterLocale': 'en',
  'modal.emailMissing': 'Please fill in your email address',
  'modal.emailInvalid': 'Please enter a valid email address',
  'modal.passwordMissing': 'Please fill in your password',
  'modal.passwordRules': 'Please fill in a valid password. Your password needs at least 8 characters, with at least one number, one special character, one lowercase character and one uppercase character',
  'modal.passwordMismatch': 'The passwords do not match. Please try again',
  'modal.oops': 'Oops',
  'modal.oopsExclaim': 'Oops!',
  'modal.genericFailure': 'Unfortunately something is not working the way it is supposed to. Please try again later',
  'modal.accountExists': 'Account exists',
  'modal.accountExistsPassword': 'I see that an account with this email address already exists. You can sign in with this account using your password',
  'modal.accountExistsSocial': 'I see that an account with this email address already exists. It is an account linked to one of your social media accounts. You can sign in by using this social media account',
  'modal.blocked': 'Blocked',
  'modal.tooManyAttempts': 'You tried too many times to sign in. You have been blocked for 15 minutes',
  'modal.invalidCredentials': 'It seems you have entered an invalid email address or password',
  'modal.codeMissing': 'Please enter the verification code from the email you have just received',
  'modal.accountCreated': 'Account created',
  'modal.accountCreatedBody': 'Your account has been successfully created. You can now sign in with your email and password',
  'modal.codeInvalid': 'That code is not correct. Please check the email and try again',
  'modal.codeExpired': 'That code has expired. Please request a new code and try again',
  'modal.codeSent': 'Code sent',
  'modal.codeSentBody': 'I have sent a new code to your email address',
  'modal.alreadyVerified': 'This email address is already verified. You can sign in with your email and password',
  'modal.emailNotVerified': 'Verify your email',
  'modal.emailNotVerifiedBody': 'Your email address has not been verified yet. I have sent a new code to your email address',
  'modal.resetCodeSent': 'Check your email',
  'modal.resetCodeSentBody': 'If an account exists for this address, I have sent it a code to reset your password',
  'modal.passwordChanged': 'Password changed',
  'modal.passwordChangedBody': 'Your password has been changed. You can now sign in with your new password',
  'modal.tooManyCodeAttempts': 'You entered a wrong code too many times. Please try again in 15 minutes',
  'oauth.failedHeading': 'Oops!',
  'oauth.failedBody': 'Hi, It seems i have an issue. Please try again',
  'oauth.signedInHeading': 'You’re signed in',
  'oauth.signedInBody': 'Æven continues in the window you started from. You can close this window.',
  'name.title': 'Hi there!',
  'name.prompt': 'Before we continue to chat, how should I call you?',
  'name.promptAnonymous': "You don't have to be anonymous with me ;)",
  'name.saveFailed': 'I could not save that name. Please try again',
  'restore.title': 'Your account is scheduled for deletion',
  'restore.body': 'Your account and all its data will be erased on {date}. Restore it to keep everything as it was.',
  'restore.action': 'Restore account',
  'restore.signOut': 'Sign out',
  'restore.failed': 'I could not restore your account. Please try again',
  'aiConsent.title': 'Your data and AI',
  'aiConsent.ownTitle': 'Answered by Æven',
  'aiConsent.own': 'We use your messages, files and recordings to answer you, on servers we manage. No other AI company gets them.',
  'aiConsent.providerTitle': 'Your own AI accounts',
  'aiConsent.provider': 'Connect an API key, ChatGPT, Claude, Grok or GitHub Copilot, and what you send it goes to that provider, under its terms.',
  'aiConsent.controlTitle': 'Change your mind anytime',
  'aiConsent.control': 'Withdraw in Settings, under Account.',
  'aiConsent.agree': 'Agree and continue',
  'invite.workspace': '{name} invited you to work on “{title}”',
  'invite.chat': '{name} invited you to the chat “{title}”',
  'invite.signIn': 'Sign in with {email} to join.',
  'invite.signUp': 'Create your account with {email} to join.',
  'apps.title': 'Sign in to {name}',
  'apps.body': '{name} ({origin}) will receive your name and email address.',
  'apps.failed': 'I could not sign you in to this app. Please try again',
  'apps.invalidTitle': "This sign-in link doesn't work",
  'apps.invalidBody': 'Go back to the app and sign in again.',
  'action.cancel': 'Cancel',
}

/** Spanish dictionary, key-identical to the Chinese source of truth. */
export const es: Record<AuthAevenKey, string> = {
  'mfa.failure': 'No pudimos completar esta solicitud. Inténtalo de nuevo.',
  'mfa.used': 'Este código ya se usó. Espera un código nuevo en tu aplicación de autenticación.',
  'mfa.restart': 'Empezar de nuevo',
  'mfa.recoveryCode': 'Código de recuperación',
  'mfa.title': 'Protege tu cuenta',
  'mfa.scan': 'Escanea este código QR con tu aplicación de autenticación y luego introduce el código de seis dígitos.',
  'mfa.manual': '¿No puedes escanear? Introduce una clave de configuración',
  'mfa.code': 'Código de autenticación',
  'mfa.confirm': 'Continuar',
  'mfa.cancel': 'Cancelar',
  'mfa.login': 'Confirma que eres tú',
  'mfa.loginInfo': 'Introduce el código de tu aplicación de autenticación para terminar de iniciar sesión.',
  'mfa.disable': 'Desactivar la verificación en dos pasos',
  'mfa.disableInfo': 'Introduce un código de autenticación para quitar esta protección extra.',
  'mfa.error': 'Revisa tu código e inténtalo de nuevo.',
  'mfa.expired': 'Esta configuración o este inicio de sesión ha caducado. Empieza de nuevo.',
  'mfa.limited': 'Demasiados intentos. Inténtalo de nuevo en cinco minutos.',
  'mfa.recovery': 'Guarda tus códigos de recuperación',
  'mfa.recoveryInfo': 'La verificación en dos pasos está activada. Guarda estos códigos en un lugar seguro. Cada código funciona una vez si pierdes el acceso a tu aplicación.',
  'mfa.saved': 'He guardado mis códigos de recuperación',
  'mfa.copy': 'Copiar los códigos de recuperación',
  'mfa.copied': 'Copiado',
  'mfa.loading': 'Preparando tu aplicación de autenticación',
  'mfa.useRecovery': 'Usar un código de recuperación',
  'mfa.useApp': 'Usar un código de autenticación',

  'action.ok': 'Aceptar',
  'action.continue': 'Continuar',
  'action.back': 'Atrás',
  'action.language': 'Idioma',
  'action.more': 'Más opciones',
  'install.app': 'Instalar app',
  'install.title': 'Añade Æven a tu pantalla de inicio',
  'install.ios': 'Toca el botón Compartir de tu navegador y elige “Añadir a pantalla de inicio”.',
  'install.android': 'Abre el menú del navegador (⋮) y elige “Instalar app” o “Añadir a pantalla de inicio”.',
  'install.ok': 'Entendido',
  'brand.home': 'Ir a la página de Æven',
  'action.signIn': 'Iniciar sesión',
  'action.signUp': 'Crear cuenta',
  'action.verify': 'Verificar',
  'action.resendCode': 'Reenviar el código',
  'action.forgotPassword': '¿Olvidaste tu contraseña?',
  'action.close': 'Cerrar',
  'action.sendCode': 'Enviar el código',
  'action.setPassword': 'Establecer la contraseña',
  'signIn.title': 'Inicia sesión en tu cuenta',
  'signIn.withEmail': 'Iniciar sesión con correo',
  'signIn.withX': 'Iniciar sesión con X',
  'signIn.withApple': 'Iniciar sesión con Apple',
  'signIn.withGoogle': 'Iniciar sesión con Google',
  'signIn.withPasskey': 'Iniciar sesión con llave de acceso',
  'action.continuePasskey': 'Continuar con llave de acceso',
  'action.usePassword': 'Usar contraseña',
  'passkey.none': 'Este correo aún no tiene una llave de acceso. Inicia sesión con tu correo y añade una en Cuenta › Seguridad.',
  'signIn.altPrompt': '¿No tienes cuenta?',
  'signUp.title': 'Crea tu cuenta',
  'signUp.withEmail': 'Crear cuenta con correo',
  'signUp.withX': 'Crear cuenta con X',
  'signUp.withApple': 'Crear cuenta con Apple',
  'signUp.withGoogle': 'Crear cuenta con Google',
  'signUp.altPrompt': '¿Ya tienes cuenta?',
  'verify.title': 'Verifica tu cuenta',
  'verify.info': 'Introduce el código de verificación del correo que acabas de recibir. Revisa también la carpeta de spam',
  'forgot.title': 'Restablece tu contraseña',
  'forgot.info': 'Introduce el correo de tu cuenta y te enviaré un código para restablecer tu contraseña',
  'reset.title': 'Introduce tu código',
  'newPassword.title': 'Establece una contraseña nueva',
  'field.name': 'Tu nombre',
  'field.email': 'Correo',
  'field.password': 'Contraseña',
  'field.confirmPassword': 'Confirmar la contraseña',
  'field.verificationCode': 'Código de verificación',
  'field.newPassword': 'Contraseña nueva',
  'field.confirmNewPassword': 'Confirmar la contraseña nueva',
  'field.showPassword': 'Mostrar la contraseña',
  'field.hidePassword': 'Ocultar la contraseña',
  'separator.or': 'o',
  'legal.prefix': 'Al continuar, aceptas los',
  'legal.terms': 'Términos del servicio',
  'legal.and': 'y la',
  'legal.privacy': 'Política de privacidad',
  'legal.helpCenterLocale': 'es',
  'modal.emailMissing': 'Escribe tu dirección de correo',
  'modal.emailInvalid': 'Introduce una dirección de correo válida',
  'modal.passwordMissing': 'Escribe tu contraseña',
  'modal.passwordRules': 'Introduce una contraseña válida. Necesita al menos 8 caracteres, con al menos un número, un carácter especial, una minúscula y una mayúscula',
  'modal.passwordMismatch': 'Las contraseñas no coinciden. Inténtalo de nuevo',
  'modal.oops': 'Vaya',
  'modal.oopsExclaim': '¡Vaya!',
  'modal.genericFailure': 'Lamentablemente algo no está funcionando como debería. Inténtalo de nuevo más tarde',
  'modal.accountExists': 'La cuenta ya existe',
  'modal.accountExistsPassword': 'Veo que ya existe una cuenta con esta dirección de correo. Puedes iniciar sesión con ella usando tu contraseña',
  'modal.accountExistsSocial': 'Veo que ya existe una cuenta con esta dirección de correo. Está vinculada a una de tus redes sociales. Puedes iniciar sesión con esa red social',
  'modal.blocked': 'Bloqueado',
  'modal.tooManyAttempts': 'Intentaste iniciar sesión demasiadas veces. Has quedado bloqueado durante 15 minutos',
  'modal.invalidCredentials': 'Parece que la dirección de correo o la contraseña no son correctas',
  'modal.codeMissing': 'Introduce el código de verificación del correo que acabas de recibir',
  'modal.accountCreated': 'Cuenta creada',
  'modal.accountCreatedBody': 'Tu cuenta se creó correctamente. Ya puedes iniciar sesión con tu correo y tu contraseña',
  'modal.codeInvalid': 'Ese código no es correcto. Revisa el correo e inténtalo de nuevo',
  'modal.codeExpired': 'Ese código ha caducado. Pide uno nuevo e inténtalo de nuevo',
  'modal.codeSent': 'Código enviado',
  'modal.codeSentBody': 'He enviado un código nuevo a tu dirección de correo',
  'modal.alreadyVerified': 'Esta dirección de correo ya está verificada. Puedes iniciar sesión con tu correo y tu contraseña',
  'modal.emailNotVerified': 'Verifica tu correo',
  'modal.emailNotVerifiedBody': 'Tu dirección de correo aún no está verificada. He enviado un código nuevo a tu dirección de correo',
  'modal.resetCodeSent': 'Revisa tu correo',
  'modal.resetCodeSentBody': 'Si existe una cuenta para esta dirección, le he enviado un código para restablecer tu contraseña',
  'modal.passwordChanged': 'Contraseña cambiada',
  'modal.passwordChangedBody': 'Tu contraseña se cambió. Ya puedes iniciar sesión con tu contraseña nueva',
  'modal.tooManyCodeAttempts': 'Introdujiste un código incorrecto demasiadas veces. Inténtalo de nuevo en 15 minutos',
  'oauth.failedHeading': '¡Vaya!',
  'oauth.failedBody': 'Hola, parece que tengo un problema. Inténtalo de nuevo',
  'oauth.signedInHeading': 'Sesión iniciada',
  'oauth.signedInBody': 'Æven continúa en la ventana desde la que empezaste. Puedes cerrar esta ventana.',
  'name.title': '¡Hola!',
  'name.prompt': 'Antes de seguir chateando, ¿cómo quieres que te llame?',
  'name.promptAnonymous': 'Conmigo no tienes que ser anónimo ;)',
  'name.saveFailed': 'No pude guardar ese nombre. Inténtalo de nuevo',
  'restore.title': 'Tu cuenta está programada para eliminarse',
  'restore.body': 'Tu cuenta y todos sus datos se borrarán el {date}. Recupérala para conservarlo todo como estaba.',
  'restore.action': 'Recuperar cuenta',
  'restore.signOut': 'Cerrar sesión',
  'restore.failed': 'No pude recuperar tu cuenta. Inténtalo de nuevo',
  'aiConsent.title': 'Tus datos y la IA',
  'aiConsent.ownTitle': 'Responde Æven',
  'aiConsent.own': 'Usamos tus mensajes, archivos y grabaciones para responderte, en servidores que gestionamos. Ninguna otra empresa de IA los recibe.',
  'aiConsent.providerTitle': 'Tus propias cuentas de IA',
  'aiConsent.provider': 'Conecta una clave de API, ChatGPT, Claude, Grok o GitHub Copilot, y lo que le envíes llega a ese proveedor, según sus condiciones.',
  'aiConsent.controlTitle': 'Cambia de opinión cuando quieras',
  'aiConsent.control': 'Retíralo en Ajustes, en la sección Cuenta.',
  'aiConsent.agree': 'Aceptar y continuar',
  'invite.workspace': '{name} te ha invitado a trabajar en “{title}”',
  'invite.chat': '{name} te ha invitado al chat “{title}”',
  'invite.signIn': 'Inicia sesión con {email} para unirte.',
  'invite.signUp': 'Crea tu cuenta con {email} para unirte.',
  'apps.title': 'Iniciar sesión en {name}',
  'apps.body': '{name} ({origin}) recibirá tu nombre y tu correo electrónico.',
  'apps.failed': 'No pude iniciar tu sesión en esta app. Inténtalo de nuevo',
  'apps.invalidTitle': 'Este enlace de inicio de sesión no funciona',
  'apps.invalidBody': 'Vuelve a la app e inicia sesión de nuevo.',
  'action.cancel': 'Cancelar',
}

/** Key domain of the Aeven authentication namespace. */
export type AuthAevenKey = keyof typeof zh

/** The dictionaries this surface ships, by locale id. */
const DICTIONARIES: Readonly<Record<string, Record<AuthAevenKey, string>>> = { en, es, zh }

/** Language used when the browser asks for none this surface ships. */
const FALLBACK = 'en'

/** One language the sign-in screens offer, named in itself. */
export interface AuthLanguage {
  readonly id: string
  /** The language's own name; it is never translated. */
  readonly label: string
}

/** The languages the sign-in screens offer, in menu order. */
export const AUTH_LANGUAGES: readonly AuthLanguage[] = [
  { id: 'en', label: 'English' },
  { id: 'zh', label: '中文' },
  { id: 'es', label: 'Español' },
]

/** Browser storage key of the language a reader picked on these screens. */
const CHOSEN_LOCALE_KEY = 'aeven.auth.locale'

/**
 * Browser storage key marking that pick as not yet carried into an account.
 * It is cleared when a sign-in takes the pick, so a later sign-in keeps the
 * account's own language unless the reader picks again on these screens.
 */
const PENDING_LOCALE_KEY = 'aeven.auth.locale.pending'

/**
 * The language a reader picked on these screens, if any.
 * @returns a shipped locale id, or undefined when none was picked or storage is unavailable.
 */
function chosenLocale(): string | undefined {
  try {
    const chosen = localStorage.getItem(CHOSEN_LOCALE_KEY)
    return chosen !== null && Object.hasOwn(DICTIONARIES, chosen) ? chosen : undefined
  } catch {
    // Storage blocked (private mode, disabled site data): the browser's languages decide.
    return undefined
  }
}

/**
 * Keep a reader's pick of language for these screens, in this browser only.
 * @param id - a locale id from {@link AUTH_LANGUAGES}.
 */
export function chooseAuthLocale(id: string): void {
  try {
    localStorage.setItem(CHOSEN_LOCALE_KEY, id)
    localStorage.setItem(PENDING_LOCALE_KEY, '1')
  } catch {
    // Storage blocked: the pick holds for nothing beyond this render, which reads the browser's languages.
  }
}

/**
 * Whether a language picked on these screens still waits for an account.
 * @returns true while {@link takePendingAuthLocale} would return a pick; false when storage is unavailable.
 */
export function authLocalePending(): boolean {
  try {
    return localStorage.getItem(PENDING_LOCALE_KEY) !== null
  } catch {
    // Storage blocked: chooseAuthLocale could not have marked a pick either.
    return false
  }
}

/**
 * Take the language picked on these screens that no account has received yet.
 * Each pick is returned once: taking it clears the pending mark.
 * @returns a shipped locale id, or undefined when nothing is pending or storage is unavailable.
 */
export function takePendingAuthLocale(): string | undefined {
  try {
    if (localStorage.getItem(PENDING_LOCALE_KEY) === null) return undefined
    localStorage.removeItem(PENDING_LOCALE_KEY)
  } catch {
    // Storage blocked: chooseAuthLocale could not have marked a pick either.
    return undefined
  }
  return chosenLocale()
}

/**
 * The language these screens show.
 * @returns the locale id copy is read from.
 */
export function authLocale(): string {
  return activeLocale()
}

/**
 * The shipped dictionary the reader picked on these screens, else the one the
 * browser asks for.
 *
 * Each requested tag matches a dictionary id exactly, then by primary subtag,
 * so `zh-CN` reaches the `zh` dictionary. `window` is the browser test, not
 * `navigator`: Node exposes a global `navigator` reporting the machine's own
 * language, which must not decide the language for a non-browser run.
 * @returns the locale id to read copy from.
 */
function activeLocale(): string {
  if (typeof window === 'undefined') return FALLBACK
  const chosen = chosenLocale()
  if (chosen !== undefined) return chosen
  // Embedders and older WebViews may omit the DOM-typed `languages` property.
  const languages = (navigator as { readonly languages?: readonly string[] }).languages
  for (const tag of [...languages ?? [], navigator.language]) {
    const requested = tag.toLowerCase()
    if (Object.hasOwn(DICTIONARIES, requested)) return requested
    /* v8 ignore next -- `split` always yields a first element; the coalesce
     * only satisfies noUncheckedIndexedAccess. */
    const primary = requested.split('-')[0] ?? ''
    if (Object.hasOwn(DICTIONARIES, primary)) return primary
  }
  return FALLBACK
}

/**
 * Read one piece of copy in the reader's language.
 * @param key - the dictionary key.
 * @returns the translated string.
 */
export function t(key: AuthAevenKey): string {
  /* v8 ignore next -- activeLocale answers only ids DICTIONARIES holds; the
   * coalesce only satisfies noUncheckedIndexedAccess. */
  return (DICTIONARIES[activeLocale()] ?? en)[key]
}
