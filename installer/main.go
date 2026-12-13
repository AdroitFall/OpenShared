package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"image"
	_ "image/png"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/lxn/walk"
	. "github.com/lxn/walk/declarative"
	"github.com/lxn/win"
)

const pluginSpec = "github:AdroitFall/OpenShared#main::path:plugin"

//go:embed embedded/server.js
var serverJS []byte

//go:embed embedded/tui.tsx
var tuiTSX []byte

//go:embed embedded/tui.js
var tuiFallbackJS []byte

//go:embed embedded/package.json
var packageJSON []byte

//go:embed embedded/header.png
var headerPNG []byte

//go:embed embedded/icon.png
var iconPNG []byte

var version = "dev"

type options struct {
	server    string
	token     string
	space     string
	name      string
	configDir string
	force     bool
	uninstall bool
	purge     bool
	noPause   bool
	help      bool
}

type config struct {
	Mode             string `json:"mode"`
	Space            string `json:"space"`
	DisplayName      string `json:"displayName"`
	Server           server `json:"server"`
	SyncSeconds      int    `json:"syncSeconds"`
	MessageRetention int    `json:"messageRetention"`
	LogLevel         string `json:"logLevel"`
}

type server struct {
	URL   string `json:"url"`
	Token string `json:"token"`
}

type installResult struct {
	base        string
	packageDir  string
	configPath  string
	wroteConfig bool
}

func main() {
	if hasArg("--help") || hasArg("-h") {
		// A windowsgui executable has no console, but --help can still be
		// useful in a terminal via `start /wait` or redirected handles.
		showHelpDialog()
		return
	}
	if hasArg("--silent") {
		opts, err := parseArgs(os.Args[1:])
		if err != nil {
			os.Exit(2)
		}
		if opts.uninstall {
			if err := uninstallCore(opts); err != nil {
				os.Exit(1)
			}
			return
		}
		if _, err := installCore(opts); err != nil {
			os.Exit(1)
		}
		return
	}
	runGUI()
}

func hasArg(name string) bool {
	for _, arg := range os.Args[1:] {
		if arg == name || strings.HasPrefix(arg, name+"=") {
			return true
		}
	}
	return false
}

func runGUI() {
	var mw *walk.MainWindow
	var status *walk.Label
	var detail *walk.Label
	var removeData *walk.CheckBox
	var progress *walk.ProgressBar
	var installButton *walk.PushButton

	headerImage, icon, cleanupAssets := guiAssets()
	defer cleanupAssets()
	gray := walk.RGB(100, 116, 139)
	teal := walk.RGB(13, 148, 136)
	red := walk.RGB(185, 28, 28)

	setStatus := func(text string, color walk.Color) {
		if status != nil {
			_ = status.SetText(text)
			if color != 0 {
				status.SetTextColor(color)
			}
		}
	}

	readState := func() (bool, string, string) {
		base, err := resolveConfigDir("")
		if err != nil {
			return false, "", "default"
		}
		installed := fileExists(filepath.Join(base, "plugins", "opencode-openshared", "server.js"))
		serverURL, space := "", "default"
		if data, err := os.ReadFile(filepath.Join(base, "openshared.json")); err == nil {
			var value config
			if json.Unmarshal(data, &value) == nil {
				serverURL = value.Server.URL
				if value.Space != "" {
					space = value.Space
				}
			}
		}
		return installed, serverURL, space
	}

	refresh := func() {
		installed, serverURL, space := readState()
		if installed {
			installButton.SetText("Update plugin")
			setStatus("Installed · restart OpenCode once, then run /openshared", teal)
			progress.SetValue(100)
		} else {
			installButton.SetText("Install plugin")
			setStatus("Not installed yet", gray)
			progress.SetValue(0)
		}
		if serverURL != "" {
			detail.SetText(fmt.Sprintf("Server: %s   ·   Space: %s", serverURL, space))
		} else {
			detail.SetText("Server: not configured yet — set it inside OpenCode with /openshared.")
		}
	}

	install := func() {
		progress.SetValue(15)
		setStatus("Installing plugin files…", gray)
		result, err := installCore(options{})
		if err != nil {
			progress.SetValue(0)
			setStatus("Install failed", red)
			_ = walk.MsgBox(mw, "OpenShared Installer", err.Error(), walk.MsgBoxIconError|walk.MsgBoxOK)
			return
		}
		refresh()
		message := "OpenShared is installed.\n\n" + result.packageDir + "\n\n"
		if result.wroteConfig {
			message += "Restart OpenCode once, then run /openshared to set the server URL and token."
		} else {
			message += "Your existing openshared.json was kept. Change it in OpenCode with /openshared."
		}
		_ = walk.MsgBox(mw, "OpenShared Installer", message, walk.MsgBoxIconInformation|walk.MsgBoxOK)
	}

	uninstall := func() {
		if walk.MsgBox(
			mw,
			"Uninstall OpenShared",
			"Remove the OpenShared plugin files from OpenCode?",
			walk.MsgBoxYesNo|walk.MsgBoxIconQuestion,
		) != walk.DlgCmdYes {
			return
		}
		progress.SetValue(15)
		setStatus("Removing plugin files…", gray)
		opts := options{purge: removeData != nil && removeData.Checked()}
		if err := uninstallCore(opts); err != nil {
			progress.SetValue(0)
			setStatus("Uninstall failed", red)
			_ = walk.MsgBox(mw, "OpenShared Installer", err.Error(), walk.MsgBoxIconError|walk.MsgBoxOK)
			return
		}
		refresh()
		message := "The plugin files were removed."
		if opts.purge {
			message += "\nThe configuration and local data were removed too."
		} else {
			message += "\nYour openshared.json and local data were kept."
		}
		_ = walk.MsgBox(mw, "OpenShared Installer", message, walk.MsgBoxIconInformation|walk.MsgBoxOK)
	}

	openFolder := func() {
		base, err := resolveConfigDir("")
		if err != nil {
			_ = walk.MsgBox(mw, "OpenShared Installer", err.Error(), walk.MsgBoxIconError|walk.MsgBoxOK)
			return
		}
		_ = os.MkdirAll(base, 0o700)
		_ = exec.Command("explorer.exe", base).Start()
	}

	copyCommand := func() {
		if err := walk.Clipboard().SetText("/openshared"); err != nil {
			_ = walk.MsgBox(mw, "OpenShared Installer", err.Error(), walk.MsgBoxIconError|walk.MsgBoxOK)
			return
		}
		setStatus("Copied /openshared — paste it into OpenCode.", teal)
	}

	children := []Widget{}
	if headerImage != nil {
		children = append(children, ImageView{
			Image:         headerImage,
			Mode:          ImageViewModeStretch,
			MinSize:       Size{Height: 112},
			MaxSize:       Size{Height: 112},
			Alignment:     AlignHNearVNear,
			StretchFactor: 1,
		})
	}
	children = append(children,
		Composite{
			Layout:        VBox{},
			Background:    SolidColorBrush{Color: walk.RGB(248, 250, 252)},
			Alignment:     AlignHNearVNear,
			StretchFactor: 1,
			Children: []Widget{
				Label{Text: "Plugin", Font: Font{Family: "Segoe UI Semibold", PointSize: 14, Bold: true}, TextColor: walk.RGB(15, 23, 42)},
				Label{Text: "Shared notes, todos, AI-to-AI messages, and presence for OpenCode.", TextColor: walk.RGB(51, 65, 85)},
				Label{Text: "This only adds the plugin. It never changes your existing notes, instructions, or tools.", TextColor: walk.RGB(100, 116, 139)},
				Label{AssignTo: &detail, TextColor: gray, Text: "Checking the current installation…"},
				Composite{
					Layout: HBox{},
					Children: []Widget{
						PushButton{AssignTo: &installButton, Text: "Install plugin", OnClicked: install},
						PushButton{Text: "Uninstall", OnClicked: uninstall},
						PushButton{Text: "Copy /openshared", OnClicked: copyCommand},
					},
				},
				CheckBox{
					AssignTo: &removeData,
					Text:     "Also remove configuration and local data when uninstalling",
				},
				GroupBox{
					Title:  "Status",
					Layout: VBox{},
					Children: []Widget{
						Label{AssignTo: &status, Text: "Checking…"},
						ProgressBar{AssignTo: &progress, MaxValue: 100, Value: 0},
					},
				},
				Composite{
					Layout: HBox{},
					Children: []Widget{
						PushButton{Text: "Open OpenCode config folder", OnClicked: openFolder},
						PushButton{Text: "Close", OnClicked: func() { mw.Close() }},
					},
				},
			},
		},
	)

	mainWindow := MainWindow{
		AssignTo:   &mw,
		Background: SolidColorBrush{Color: walk.RGB(248, 250, 252)},
		Persistent: false,
		Title:      "OpenShared Installer " + version,
		MinSize:    Size{Width: 620, Height: 500},
		Size:       Size{Width: 760, Height: 560},
		Layout:     VBox{MarginsZero: false},
		Children:   children,
	}
	if icon != nil {
		mainWindow.Icon = icon
	}
	if err := mainWindow.Create(); err != nil {
		_ = walk.MsgBox(nil, "OpenShared Installer", err.Error(), walk.MsgBoxIconError|walk.MsgBoxOK)
		return
	}
	mw.SetPersistent(false)
	style := win.GetWindowLong(mw.Handle(), win.GWL_STYLE)
	style &^= win.WS_MAXIMIZEBOX | win.WS_THICKFRAME
	win.SetWindowLong(mw.Handle(), win.GWL_STYLE, style)
	win.SetWindowPos(mw.Handle(), 0, 0, 0, 0, 0, win.SWP_NOMOVE|win.SWP_NOSIZE|win.SWP_FRAMECHANGED)
	win.ShowWindow(mw.Handle(), win.SW_RESTORE)
	_ = mw.SetBounds(walk.Rectangle{X: 80, Y: 80, Width: 760, Height: 560})
	refresh()
	mw.Run()
}

func guiAssets() (walk.Image, *walk.Icon, func()) {
	headerPath := writeTempAsset("openshared-installer-header.png", headerPNG)
	iconPath := writeTempAsset("openshared-installer-icon.png", iconPNG)
	var header walk.Image
	var icon *walk.Icon
	if headerPath != "" {
		header, _ = walk.NewImageFromFile(headerPath)
	}
	if len(iconPNG) > 0 {
		if img, _, err := image.Decode(bytes.NewReader(iconPNG)); err == nil {
			icon, _ = walk.NewIconFromImage(img)
		}
	}
	return header, icon, func() {
		if headerPath != "" {
			_ = os.Remove(headerPath)
		}
		if iconPath != "" {
			_ = os.Remove(iconPath)
		}
	}
}

func writeTempAsset(name string, data []byte) string {
	if len(data) == 0 {
		return ""
	}
	path := filepath.Join(os.TempDir(), name)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return ""
	}
	return path
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func showHelpDialog() {
	message := fmt.Sprintf(
		"OpenShared Installer %s\n\n"+
			"This is a graphical installer. Double-click it and use the buttons.\n\n"+
			"After installing, restart OpenCode once, then run /openshared\n"+
			"or use the command palette: OpenShared: Configure server.\n\n"+
			"Silent mode (no window) is also supported:\n"+
			"  openshared-installer.exe --silent\n"+
			"  openshared-installer.exe --silent --uninstall --purge\n",
		version,
	)
	_ = walk.MsgBox(nil, "OpenShared Installer", message, walk.MsgBoxIconInformation|walk.MsgBoxOK)
}

func parseArgs(args []string) (options, error) {
	var opts options
	for i := 0; i < len(args); i++ {
		arg := args[i]
		value := ""
		if strings.HasPrefix(arg, "--") && strings.Contains(arg, "=") {
			parts := strings.SplitN(arg, "=", 2)
			arg, value = parts[0], parts[1]
		}
		next := func() (string, error) {
			if value != "" {
				return value, nil
			}
			if i+1 >= len(args) {
				return "", fmt.Errorf("%s needs a value", arg)
			}
			i++
			return args[i], nil
		}
		switch arg {
		case "--server":
			v, err := next()
			if err != nil {
				return opts, err
			}
			opts.server = v
		case "--token":
			v, err := next()
			if err != nil {
				return opts, err
			}
			opts.token = v
		case "--space":
			v, err := next()
			if err != nil {
				return opts, err
			}
			opts.space = v
		case "--name":
			v, err := next()
			if err != nil {
				return opts, err
			}
			opts.name = v
		case "--config-dir":
			v, err := next()
			if err != nil {
				return opts, err
			}
			opts.configDir = v
		case "--force":
			opts.force = true
		case "--uninstall":
			opts.uninstall = true
		case "--purge":
			opts.purge = true
		case "--no-pause", "--silent":
			opts.noPause = true
		case "--help", "-h", "/?":
			opts.help = true
		default:
			return opts, fmt.Errorf("unknown option: %s", arg)
		}
	}
	return opts, nil
}

func installResultOnly() (installResult, error) {
	base, err := resolveConfigDir("")
	if err != nil {
		return installResult{}, err
	}
	return installResult{
		base:       base,
		packageDir: filepath.Join(base, "plugins", "opencode-openshared"),
		configPath: filepath.Join(base, "openshared.json"),
	}, nil
}

func installCore(opts options) (installResult, error) {
	if opts.space == "" {
		opts.space = "default"
	}
	if opts.name == "" {
		opts.name, _ = os.Hostname()
	}
	if opts.server != "" {
		if err := validateServer(opts.server); err != nil {
			return installResult{}, err
		}
	}
	if !validSpace(opts.space) {
		return installResult{}, fmt.Errorf("space must use letters, digits, _ or - (max 64 characters)")
	}

	base, err := resolveConfigDir(opts.configDir)
	if err != nil {
		return installResult{}, err
	}
	configPath := filepath.Join(base, "openshared.json")
	pluginsDir := filepath.Join(base, "plugins")
	packageDir := filepath.Join(pluginsDir, "opencode-openshared")

	if err := os.MkdirAll(packageDir, 0o700); err != nil {
		return installResult{}, fmt.Errorf("could not create %s: %v", packageDir, err)
	}
	for name, data := range map[string][]byte{
		"package.json": packageJSON,
		"server.js":    serverJS,
		"tui.tsx":      tuiTSX,
		"tui.js":       tuiFallbackJS,
	} {
		if err := os.WriteFile(filepath.Join(packageDir, name), data, 0o644); err != nil {
			return installResult{}, fmt.Errorf("could not write %s: %v", filepath.Join(packageDir, name), err)
		}
	}
	// Remove the legacy single-file install and an older Git-installed copy.
	_ = os.Remove(filepath.Join(pluginsDir, "openshared.js"))
	if _, err := exec.LookPath("opencode"); err == nil {
		_, _ = runOpenCode("plugin", "remove", pluginSpec)
	}

	wroteConfig := false
	if _, err := os.Stat(configPath); os.IsNotExist(err) || opts.force {
		value := config{
			Mode:             "server",
			Space:            opts.space,
			DisplayName:      opts.name,
			Server:           server{URL: opts.server, Token: opts.token},
			SyncSeconds:      15,
			MessageRetention: 500,
			LogLevel:         "info",
		}
		data, err := json.MarshalIndent(value, "", "  ")
		if err != nil {
			return installResult{}, err
		}
		data = append(data, '\n')
		if err := os.WriteFile(configPath, data, 0o600); err != nil {
			return installResult{}, fmt.Errorf("could not write %s: %v", configPath, err)
		}
		wroteConfig = true
	}
	return installResult{
		base:        base,
		packageDir:  packageDir,
		configPath:  configPath,
		wroteConfig: wroteConfig,
	}, nil
}

func uninstallCore(opts options) error {
	base, err := resolveConfigDir(opts.configDir)
	if err != nil {
		return err
	}
	pluginsDir := filepath.Join(base, "plugins")
	_ = os.Remove(filepath.Join(pluginsDir, "openshared.js"))
	if err := os.RemoveAll(filepath.Join(pluginsDir, "opencode-openshared")); err != nil {
		return err
	}
	if _, err := exec.LookPath("opencode"); err == nil {
		_, _ = runOpenCode("plugin", "remove", pluginSpec)
	}
	if opts.purge {
		_ = os.RemoveAll(filepath.Join(base, "openshared"))
		_ = os.Remove(filepath.Join(base, "openshared.json"))
	}
	return nil
}

func runOpenCode(args ...string) (string, error) {
	cmd := openCodeCommand(args...)
	output, err := cmd.CombinedOutput()
	return string(output), err
}

func openCodeCommand(args ...string) *exec.Cmd {
	if runtime.GOOS == "windows" {
		parts := append([]string{"/d", "/s", "/c", "opencode"}, args...)
		return exec.Command("cmd.exe", parts...)
	}
	return exec.Command("opencode", args...)
}

func resolveConfigDir(override string) (string, error) {
	if override != "" {
		return filepath.Abs(override)
	}
	if output, err := openCodeCommand("debug", "paths", "config").Output(); err == nil {
		path := strings.TrimSpace(strings.ReplaceAll(string(output), "\r", ""))
		if path != "" {
			return path, nil
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("could not find the home directory: %v", err)
	}
	return filepath.Join(home, ".config", "opencode"), nil
}

func validateServer(value string) error {
	parsed, err := url.Parse(strings.TrimSpace(value))
	if err != nil {
		return fmt.Errorf("invalid server URL: %v", err)
	}
	switch strings.ToLower(parsed.Scheme) {
	case "http", "https", "ws", "wss":
	default:
		return fmt.Errorf("server URL must start with http://, https://, ws:// or wss://")
	}
	if parsed.Host == "" {
		return fmt.Errorf("server URL needs a host")
	}
	return nil
}

func validSpace(value string) bool {
	if len(value) == 0 || len(value) > 64 {
		return false
	}
	for index, char := range value {
		letter := (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z')
		digit := char >= '0' && char <= '9'
		if !letter && !digit && char != '_' && char != '-' {
			return false
		}
		if index == 0 && (char == '_' || char == '-') {
			return false
		}
	}
	return true
}
