# Compatibility with VS Code extensions

Twominal Code runs VS Code extensions without changes to them. This page says how well, with the 100 extensions that are downloaded most from [Open VSX](https://open-vsx.org), and which ones cannot work.

<!-- result -->
**96 of 100 pass** with version 0.1.0 (2026-12-15). 85 of them do so without any error, and 11 with errors that the remarks explain.
<!-- /result -->

## How they are tried

`npm run compat` tries each one by itself, with those it depends on:

1. It is started in this app's window and extension host, with a small project open.
2. Files of its languages are opened, and it is asked for symbols, a hover, completions and formatting.
3. Each of its views is shown.

It passes if it starts, and if nothing goes wrong in all this that the remarks do not explain. This does not prove that all of it works: nobody signs in, nothing is debugged, and nobody looks at what is drawn. Only Linux on ARM was tried, not macOS, Windows or Linux on x64.

These are the programs of many publishers, so each runs in a Linux container with no network and an empty home folder. Some need a service, an account or another program there, and say so. Such an error counts as passed if its cause was looked up, and the remark names it. The container has the programs that the languages need: Java, Go, Rust, Dart, Ruby, PHP, CMake and clangd. Without them, more extensions would report errors.

<!-- table -->
| | Extension | Version | Result | Remarks |
| --- | --- | --- | --- | --- |
| 1 | [meta.pyrefly](https://open-vsx.org/extension/meta/pyrefly) | 1.5.9004 | passes |  |
| 2 | [Anthropic.claude-code](https://open-vsx.org/extension/Anthropic/claude-code) | 2.1.346 | passes |  |
| 3 | [ms-python.python](https://open-vsx.org/extension/ms-python/python) | 2026.14.0 | passes |  |
| 4 | [ms-python.debugpy](https://open-vsx.org/extension/ms-python/debugpy) | 2026.6.0 | passes |  |
| 5 | [redhat.java](https://open-vsx.org/extension/redhat/java) | 1.60.2026121108 | passes |  |
| 6 | [ms-python.vscode-python-envs](https://open-vsx.org/extension/ms-python/vscode-python-envs) | 1.46.0 | passes |  |
| 7 | [devsense.composer-php-vscode](https://open-vsx.org/extension/devsense/composer-php-vscode) | 1.76.19641 | passes |  |
| 8 | [devsense.profiler-php-vscode](https://open-vsx.org/extension/devsense/profiler-php-vscode) | 1.76.19641 | passes |  |
| 9 | [Shopify.ruby-lsp](https://open-vsx.org/extension/Shopify/ruby-lsp) | 0.10.8 | passes | Tries to show every open file in its list of gems, and writes an error for those that are in none. |
| 10 | [devsense.phptools-vscode](https://open-vsx.org/extension/devsense/phptools-vscode) | 1.76.19641 | passes | Tried without PHP IntelliSense, a member of its pack, which has no build for Linux on arm64. |
| 11 | [golang.Go](https://open-vsx.org/extension/golang/Go) | 0.58.0 | passes | Without a network, as here, it can neither install its helper nor look for the latest version of Go. |
| 12 | [vscjava.vscode-java-dependency](https://open-vsx.org/extension/vscjava/vscode-java-dependency) | 0.27.7 | passes |  |
| 13 | [llvm-vs-code-extensions.vscode-clangd](https://open-vsx.org/extension/llvm-vs-code-extensions/vscode-clangd) | 0.6.0 | passes |  |
| 14 | [vscjava.vscode-java-debug](https://open-vsx.org/extension/vscjava/vscode-java-debug) | 0.60.0 | passes |  |
| 15 | [vscjava.vscode-java-test](https://open-vsx.org/extension/vscjava/vscode-java-test) | 0.47.0 | passes |  |
| 16 | [vscjava.vscode-maven](https://open-vsx.org/extension/vscjava/vscode-maven) | 0.45.3 | passes |  |
| 17 | [vscjava.vscode-gradle](https://open-vsx.org/extension/vscjava/vscode-gradle) | 3.18.0 | passes |  |
| 18 | [vscjava.vscode-java-pack](https://open-vsx.org/extension/vscjava/vscode-java-pack) | 0.31.2 | passes | At the first start it reads the log of the Java server before there is one. |
| 19 | [eamodio.gitlens](https://open-vsx.org/extension/eamodio/gitlens) | 2026.12.120409 | passes | Without a network, as here, its service cannot be asked. |
| 20 | [ms-azuretools.vscode-containers](https://open-vsx.org/extension/ms-azuretools/vscode-containers) | 2.4.5 | passes | Neither a network nor a Docker server was there. |
| 21 | [openai.chatgpt](https://open-vsx.org/extension/openai/chatgpt) | 26.51209.32027 | passes |  |
| 22 | [magicstack.MagicPython](https://open-vsx.org/extension/magicstack/MagicPython) | 1.1.1 | passes |  |
| 23 | [EricSia.pythonsnippets3](https://open-vsx.org/extension/EricSia/pythonsnippets3) | 3.3.18 | passes |  |
| 24 | [ms-toolsai.jupyter](https://open-vsx.org/extension/ms-toolsai/jupyter) | 2025.9.1 | passes |  |
| 25 | [Vue.volar](https://open-vsx.org/extension/Vue/volar) | 3.4.1 | passes |  |
| 26 | [ms-toolsai.jupyter-renderers](https://open-vsx.org/extension/ms-toolsai/jupyter-renderers) | 1.3.0 | passes |  |
| 27 | [ms-toolsai.jupyter-keymap](https://open-vsx.org/extension/ms-toolsai/jupyter-keymap) | 1.1.2 | passes |  |
| 28 | [esbenp.prettier-vscode](https://open-vsx.org/extension/esbenp/prettier-vscode) | 12.4.0 | passes |  |
| 29 | [ms-toolsai.vscode-jupyter-cell-tags](https://open-vsx.org/extension/ms-toolsai/vscode-jupyter-cell-tags) | 0.1.9 | passes |  |
| 30 | [redhat.vscode-yaml](https://open-vsx.org/extension/redhat/vscode-yaml) | 2.1.2026121108 | passes |  |
| 31 | [ms-toolsai.vscode-jupyter-slideshow](https://open-vsx.org/extension/ms-toolsai/vscode-jupyter-slideshow) | 0.1.6 | passes |  |
| 32 | [devsense.intelli-php-vscode](https://open-vsx.org/extension/devsense/intelli-php-vscode) | 0.12.17700 | **not tried** | There is no build of devsense.intelli-php-vscode 0.12.17700 for Linux on arm64, so it was not tried. |
| 33 | [rust-lang.rust-analyzer](https://open-vsx.org/extension/rust-lang/rust-analyzer) | 0.4.3151 | passes |  |
| 34 | [saoudrizwan.claude-dev](https://open-vsx.org/extension/saoudrizwan/claude-dev) | 4.1.28 | passes |  |
| 35 | [ms-azuretools.vscode-docker](https://open-vsx.org/extension/ms-azuretools/vscode-docker) | 2.0.0 | passes | Neither a network nor a Docker server was there. |
| 36 | [PKief.material-icon-theme](https://open-vsx.org/extension/PKief/material-icon-theme) | 5.41.0 | passes |  |
| 37 | [dbaeumer.vscode-eslint](https://open-vsx.org/extension/dbaeumer/vscode-eslint) | 3.0.34 | passes |  |
| 38 | [GitHub.vscode-pull-request-github](https://open-vsx.org/extension/GitHub/vscode-pull-request-github) | 0.174.0 | **cannot work** | It needs unstable parts of the extension API, which VS Code gives only to a few extensions. |
| 39 | [Dart-Code.dart-code](https://open-vsx.org/extension/Dart-Code/dart-code) | 3.149.20261204 | passes |  |
| 40 | [Dart-Code.flutter](https://open-vsx.org/extension/Dart-Code/flutter) | 3.149.20261204 | passes |  |
| 41 | [jlcodes.antigravity-cockpit](https://open-vsx.org/extension/jlcodes/antigravity-cockpit) | 2.1.53 | passes | Looks for a running Antigravity, which was not there. |
| 42 | [quarto.quarto](https://open-vsx.org/extension/quarto/quarto) | 1.141.0 | passes |  |
| 43 | [kilocode.kilo-code](https://open-vsx.org/extension/kilocode/kilo-code) | 7.8.40 | passes |  |
| 44 | [googlecloudtools.datacloud](https://open-vsx.org/extension/googlecloudtools/datacloud) | 1.4.0 | passes | Writes one error at its start: a chart library in it looks for a part that the extension does not load. |
| 45 | [GitHub.vscode-github-actions](https://open-vsx.org/extension/GitHub/vscode-github-actions) | 0.32.3 | passes |  |
| 46 | [anyscalecompute.anyscale-workspaces](https://open-vsx.org/extension/anyscalecompute/anyscale-workspaces) | 0.2.48 | passes | Needs a Ray server on this computer, which was not there. |
| 47 | [Google.geminicodeassist](https://open-vsx.org/extension/Google/geminicodeassist) | 2.113.0 | **cannot work** | It loads a part of VS Code's own program, which this app does not have. |
| 48 | [charliermarsh.ruff](https://open-vsx.org/extension/charliermarsh/ruff) | 2026.100.0 | passes |  |
| 49 | [amazonwebservices.aws-toolkit-vscode](https://open-vsx.org/extension/amazonwebservices/aws-toolkit-vscode) | 4.21.0 | passes |  |
| 50 | [MS-CEINTL.vscode-language-pack-zh-hans](https://open-vsx.org/extension/MS-CEINTL/vscode-language-pack-zh-hans) | 1.148.0 | passes |  |
| 51 | [mechatroner.rainbow-csv](https://open-vsx.org/extension/mechatroner/rainbow-csv) | 3.24.1 | passes |  |
| 52 | [posit.shiny](https://open-vsx.org/extension/posit/shiny) | 1.5.1 | passes |  |
| 53 | [ms-vscode.js-debug](https://open-vsx.org/extension/ms-vscode/js-debug) | 1.140.1 | passes |  |
| 54 | [rangav.vscode-thunder-client](https://open-vsx.org/extension/rangav/vscode-thunder-client) | 3.2.7 | passes |  |
| 55 | [ritwickdey.LiveServer](https://open-vsx.org/extension/ritwickdey/LiveServer) | 5.7.10 | passes |  |
| 56 | [GitLab.gitlab-workflow](https://open-vsx.org/extension/GitLab/gitlab-workflow) | 7.11.1 | passes |  |
| 57 | [detachhead.basedpyright](https://open-vsx.org/extension/detachhead/basedpyright) | 1.40.2 | passes | Needs the Python extension as well, and does not say so in its manifest. |
| 58 | [Angular.ng-template](https://open-vsx.org/extension/Angular/ng-template) | 22.2.0 | passes |  |
| 59 | [aryansudhir.contextcheck](https://open-vsx.org/extension/aryansudhir/contextcheck) | 0.1.1 | passes |  |
| 60 | [Codeium.windsurfPyright](https://open-vsx.org/extension/Codeium/windsurfPyright) | 1.29.6 | **cannot work** | Its maker allows it only in an editor of their own. You could use detachhead.basedpyright or meta.pyrefly instead. |
| 61 | [ms-vscode.powershell](https://open-vsx.org/extension/ms-vscode/powershell) | 2025.4.0 | passes |  |
| 62 | [synedra.auto-run-command](https://open-vsx.org/extension/synedra/auto-run-command) | 1.6.1 | passes |  |
| 63 | [bradlc.vscode-tailwindcss](https://open-vsx.org/extension/bradlc/vscode-tailwindcss) | 0.16.0 | passes |  |
| 64 | [shd101wyy.markdown-preview-enhanced](https://open-vsx.org/extension/shd101wyy/markdown-preview-enhanced) | 0.8.42 | passes |  |
| 65 | [hashicorp.terraform](https://open-vsx.org/extension/hashicorp/terraform) | 2.40.1 | passes | Needs the program Terraform, which was not there. |
| 66 | [ms-vscode.cmake-tools](https://open-vsx.org/extension/ms-vscode/cmake-tools) | 1.25.10 | passes |  |
| 67 | [EditorConfig.EditorConfig](https://open-vsx.org/extension/EditorConfig/EditorConfig) | 0.18.2 | passes |  |
| 68 | [cweijan.vscode-office](https://open-vsx.org/extension/cweijan/vscode-office) | 4.2.3 | passes |  |
| 69 | [REditorSupport.r](https://open-vsx.org/extension/REditorSupport/r) | 3.5.20261212 | passes |  |
| 70 | [ms-vscode.live-server](https://open-vsx.org/extension/ms-vscode/live-server) | 0.4.20 | passes |  |
| 71 | [SonarSource.sonarlint-vscode](https://open-vsx.org/extension/SonarSource/sonarlint-vscode) | 6.5.0 | passes |  |
| 72 | [amazonwebservices.amazon-q-vscode](https://open-vsx.org/extension/amazonwebservices/amazon-q-vscode) | 2.12.0 | passes |  |
| 73 | [streetsidesoftware.code-spell-checker](https://open-vsx.org/extension/streetsidesoftware/code-spell-checker) | 4.10.0 | passes |  |
| 74 | [anysphere.pyright](https://open-vsx.org/extension/anysphere/pyright) | 1.1.327 | passes |  |
| 75 | [bmewburn.vscode-intelephense-client](https://open-vsx.org/extension/bmewburn/vscode-intelephense-client) | 1.18.5 | passes |  |
| 76 | [ms-dotnettools.vscode-dotnet-runtime](https://open-vsx.org/extension/ms-dotnettools/vscode-dotnet-runtime) | 3.2.0 | passes |  |
| 77 | [svelte.svelte-vscode](https://open-vsx.org/extension/svelte/svelte-vscode) | 110.3.4 | passes |  |
| 78 | [ms-vscode.js-debug-companion](https://open-vsx.org/extension/ms-vscode/js-debug-companion) | 1.1.3 | passes |  |
| 79 | [MermaidChart.vscode-mermaid-chart](https://open-vsx.org/extension/MermaidChart/vscode-mermaid-chart) | 2.8.3 | passes |  |
| 80 | [ms-vscode.vscode-js-profile-table](https://open-vsx.org/extension/ms-vscode/vscode-js-profile-table) | 1.0.11 | passes |  |
| 81 | [Prisma.prisma-insider](https://open-vsx.org/extension/Prisma/prisma-insider) | 31.12.17 | passes | Looks for its stable version in VS Code's own folder. Without that folder this fails, and a hint about the colour theme is left out. |
| 82 | [VMware.vscode-spring-boot](https://open-vsx.org/extension/VMware/vscode-spring-boot) | 2.6.2026121200 | passes |  |
| 83 | [vscodevim.vim](https://open-vsx.org/extension/vscodevim/vim) | 1.33.1 | passes |  |
| 84 | [RooVeterinaryInc.roo-cline](https://open-vsx.org/extension/RooVeterinaryInc/roo-cline) | 3.54.0 | passes | Without a network, as here, it cannot get the lists of models. |
| 85 | [jmxgrog.vscode-nuget-package-manager](https://open-vsx.org/extension/jmxgrog/vscode-nuget-package-manager) | 1.1.6 | passes |  |
| 86 | [DavidAnson.vscode-markdownlint](https://open-vsx.org/extension/DavidAnson/vscode-markdownlint) | 0.63.1 | passes |  |
| 87 | [tomoki1207.pdf](https://open-vsx.org/extension/tomoki1207/pdf) | 1.2.2 | passes |  |
| 88 | [aryansudhir.cognispec](https://open-vsx.org/extension/aryansudhir/cognispec) | 0.1.0 | passes |  |
| 89 | [openai.codex-audio](https://open-vsx.org/extension/openai/codex-audio) | 26.1209.32027 | passes |  |
| 90 | [Continue.continue](https://open-vsx.org/extension/Continue/continue) | 2.1.0 | passes |  |
| 91 | [posit.publisher](https://open-vsx.org/extension/posit/publisher) | 2.15.2 | passes |  |
| 92 | [redhat.vscode-xml](https://open-vsx.org/extension/redhat/vscode-xml) | 0.31.2026121009 | passes |  |
| 93 | [ms-python.black-formatter](https://open-vsx.org/extension/ms-python/black-formatter) | 2026.8.0 | passes |  |
| 94 | [MS-CEINTL.vscode-language-pack-ja](https://open-vsx.org/extension/MS-CEINTL/vscode-language-pack-ja) | 1.148.0 | passes |  |
| 95 | [vscode-icons-team.vscode-icons](https://open-vsx.org/extension/vscode-icons-team/vscode-icons) | 13.0.0 | passes |  |
| 96 | [Google.gemini-cli-vscode-ide-companion](https://open-vsx.org/extension/Google/gemini-cli-vscode-ide-companion) | 0.20.0 | passes |  |
| 97 | [Prisma.prisma](https://open-vsx.org/extension/Prisma/prisma) | 31.13.0 | passes |  |
| 98 | [highagency.pencildev](https://open-vsx.org/extension/highagency/pencildev) | 0.6.87 | passes |  |
| 99 | [usernamehw.errorlens](https://open-vsx.org/extension/usernamehw/errorlens) | 3.30.0 | passes |  |
| 100 | [vadimcn.vscode-lldb](https://open-vsx.org/extension/vadimcn/vscode-lldb) | 1.12.3 | passes |  |
<!-- /table -->

## Extensions that cannot work

Twominal Code does not install these, and says why.

<!-- incompatible -->
**Microsoft allows them only in its own products**

- C/C++ (`ms-vscode.cpptools`). Similar: `llvm-vs-code-extensions.vscode-clangd`
- C/C++ Extension Pack (`ms-vscode.cpptools-extension-pack`). Similar: `llvm-vs-code-extensions.vscode-clangd`
- Pylance (`ms-python.vscode-pylance`). Similar: `detachhead.basedpyright`, `meta.pyrefly`
- C# Dev Kit (`ms-dotnettools.csdevkit`)
- IntelliCode (`visualstudioexptteam.vscodeintellicode`)
- IntelliCode Completions (`visualstudioexptteam.vscodeintellicode-completions`)
- Live Share (`ms-vsliveshare.vsliveshare`)

**They work on another computer or in a container, which this app cannot**

- Remote - SSH (`ms-vscode-remote.remote-ssh`)
- Remote - SSH: Editing Configuration Files (`ms-vscode-remote.remote-ssh-edit`)
- Dev Containers (`ms-vscode-remote.remote-containers`)
- WSL (`ms-vscode-remote.remote-wsl`)
- Remote Development (`ms-vscode-remote.vscode-remote-extensionpack`)
- Remote Explorer (`ms-vscode.remote-explorer`)
- Remote - Tunnels (`ms-vscode.remote-server`)

**They are built on unstable parts of the extension API**

- GitHub Copilot (`github.copilot`)
- GitHub Copilot Chat (`github.copilot-chat`)
- GitHub Pull Requests (`github.vscode-pull-request-github`)

**Their makers allow them only in an editor of their own**

- Devin Pyright (`codeium.windsurfpyright`). Similar: `detachhead.basedpyright`, `meta.pyrefly`

**They load a part of VS Code's own program**

- Gemini Code Assist (`google.geminicodeassist`)
<!-- /incompatible -->

An extension also has to fit the version of the extension API that Twominal Code has. One whose program is made for VS Code in a browser only is refused, too.

## Unstable parts of the API

Installed extensions get only the stable API. If one asks for more, the output **Extension Host** says so. There is one exception: an extension may offer to have a say in which ports are forwarded, and in how values are drawn while debugging. Twominal Code accepts such offers and never uses them. Otherwise the Python Debugger would not start.
