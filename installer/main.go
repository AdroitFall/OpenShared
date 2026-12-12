package main

import (
	"bufio"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

const pluginSpec = "github:AdroitFall/OpenShared#main::path:plugin"

//go:embed embedded/server.js
var serverJS []byte

//go:embed embedded/tui.js
var tuiJS []byte

//go:embed embedded/package.json
var packageJSON []byte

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

func main() {
	opts, err := parseArgs(os.Args[1:])
	if err != nil {
		fail(err.Error(), false)
	}
	if opts.help {
		usage()
		return
	}
	if opts.uninstall {
		uninstall(opts)
		pause(opts)
		return
	}

	reader := bufio.NewReader(os.Stdin)
	interactive := isTerminal()

	if opts.space == "" {
		opts.space = "default"
	}
	if opts.name == "" {
		opts.name, _ = os.Hostname()
	}
	if opts.server != "" {
		if err := validateServer(opts.server); err != nil {
			fail(err.Error(), interactive)
		}
	}
	if !validSpace(opts.space) {
		fail("space must use letters, digits, _ or - (max 64 characters).", interactive)
	}

	base, err := resolveConfigDir(opts.configDir)
	if err != nil {
		fail(err.Error(), interactive)
	}
	configPath := filepath.Join(base, "openshared.json")

	if _, err := os.Stat(configPath); err == nil && !opts.force {
		overwrite := false
		if interactive {
			overwrite = confirm(reader, fmt.Sprintf("%s already exists. Overwrite?", configPath))
		}
		if !overwrite {
			fmt.Printf("Keeping existing %s.\nUse --force to replace it.\n", configPath)
			pause(opts)
			return
		}
	}

	if err := os.MkdirAll(base, 0o700); err != nil {
		fail(fmt.Sprintf("could not create %s: %v", base, err), interactive)
	}
	pluginsDir := filepath.Join(base, "plugins")
	packageDir := filepath.Join(pluginsDir, "opencode-openshared")
	if err := os.MkdirAll(packageDir, 0o700); err != nil {
		fail(fmt.Sprintf("could not create %s: %v", packageDir, err), interactive)
	}
	for name, data := range map[string][]byte{
		"package.json": packageJSON,
		"server.js":    serverJS,
		"tui.js":       tuiJS,
	} {
		if err := os.WriteFile(filepath.Join(packageDir, name), data, 0o644); err != nil {
			fail(fmt.Sprintf("could not write %s: %v", filepath.Join(packageDir, name), err), interactive)
		}
	}
	// Remove the legacy single-file install and an older Git-installed copy.
	_ = os.Remove(filepath.Join(pluginsDir, "openshared.js"))
	if _, err := exec.LookPath("opencode"); err == nil {
		_, _ = runOpenCode("plugin", "remove", pluginSpec)
	}
	fmt.Printf("Installed plugin: %s\n", packageDir)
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
		fail(err.Error(), interactive)
	}
	data = append(data, '\n')
	if err := os.WriteFile(configPath, data, 0o600); err != nil {
		fail(fmt.Sprintf("could not write %s: %v", configPath, err), interactive)
	}

	fmt.Println()
	fmt.Println("OpenShared files are installed.")
	fmt.Printf("  plugin: %s\n", packageDir)
	fmt.Printf("  config: %s\n", configPath)
	fmt.Printf("  space:  %s\n", opts.space)
	if opts.server == "" {
		fmt.Println()
		fmt.Println("No server URL was set. Configure it at any time inside OpenCode:")
		fmt.Println("  run /openshared")
		fmt.Println("  or open the command palette and choose \"OpenShared: Configure server\".")
	} else {
		fmt.Printf("  server: %s\n", opts.server)
	}
	fmt.Println()
	fmt.Println("Restart OpenCode or run /reload, then configure or check it with:")
	fmt.Println("  /openshared")
	fmt.Println()
	fmt.Println("The plugin is additive: it does not change existing notes, instructions, sessions, or tools.")
	pause(opts)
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
		case "--no-pause":
			opts.noPause = true
		case "--help", "-h", "/?":
			opts.help = true
		default:
			return opts, fmt.Errorf("unknown option: %s", arg)
		}
	}
	return opts, nil
}

func usage() {
	fmt.Printf("OpenShared plugin installer %s\n\n", version)
	fmt.Println("Installs the bundled OpenShared plugin directly. No git, npm, or network access is required.")
	fmt.Println()
	fmt.Println("Usage: openshared-installer.exe [options]")
	fmt.Println()
	fmt.Println("Without options it installs the files and leaves the server URL unset.")
	fmt.Println("Configure it later inside OpenCode with /openshared.")
	fmt.Println()
	fmt.Println("Options:")
	fmt.Println("  --server <url>       Optional server URL (https://host, http://host, ws://host, wss://host)")
	fmt.Println("  --token <token>      Optional shared server token")
	fmt.Println("  --space <name>       Space/room name (default: default)")
	fmt.Println("  --name <name>        Display name for this OpenCode instance")
	fmt.Println("  --force              Replace an existing openshared.json")
	fmt.Println("  --config-dir <path>  Override the OpenCode config directory")
	fmt.Println("  --uninstall          Remove the bundled plugin files and older Git entry")
	fmt.Println("  --purge              With --uninstall, also remove local OpenShared config and data")
	fmt.Println("  --no-pause           Do not wait for Enter before exiting")
	fmt.Println("  -h, --help           Show this help")
	fmt.Println()
	fmt.Println("Examples:")
	fmt.Println(`  openshared-installer.exe`)
	fmt.Println(`  openshared-installer.exe --server https://openshared.example.com --token <token>`)
	fmt.Println(`  openshared-installer.exe --uninstall --purge`)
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

func uninstall(opts options) {
	base, err := resolveConfigDir(opts.configDir)
	if err != nil {
		fail(err.Error(), isTerminal())
	}
	pluginPath := filepath.Join(base, "plugins", "openshared.js")
	if err := os.Remove(pluginPath); err != nil {
		if !os.IsNotExist(err) {
			fmt.Printf("warning: could not remove %s: %v\n", pluginPath, err)
		}
	}
	packageDir := filepath.Join(base, "plugins", "opencode-openshared")
	if err := os.RemoveAll(packageDir); err != nil {
		fmt.Printf("warning: could not remove %s: %v\n", packageDir, err)
	} else {
		fmt.Printf("Removed %s\n", packageDir)
	}

	if _, err := exec.LookPath("opencode"); err == nil {
		if output, err := runOpenCode("plugin", "remove", pluginSpec); err != nil {
			text := strings.TrimSpace(output)
			if text != "" && !strings.Contains(text, "not configured") {
				fmt.Printf("warning: %s\n", text)
			}
		}
	}

	if opts.purge {
		for _, path := range []string{
			filepath.Join(base, "openshared"),
			filepath.Join(base, "plugins", "opencode-openshared"),
		} {
			if err := os.RemoveAll(path); err != nil {
				fmt.Printf("warning: could not remove %s: %v\n", path, err)
			}
		}
		_ = os.Remove(filepath.Join(base, "openshared.json"))
		fmt.Println("Removed local OpenShared configuration and data.")
	} else {
		fmt.Println("Local OpenShared configuration and data were kept (use --purge to remove them).")
	}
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

func isTerminal() bool {
	info, err := os.Stdin.Stat()
	if err != nil {
		return false
	}
	return (info.Mode() & os.ModeCharDevice) != 0
}

func ask(reader *bufio.Reader, label, fallback string) string {
	if fallback != "" {
		fmt.Printf("%s [%s]: ", label, fallback)
	} else {
		fmt.Printf("%s: ", label)
	}
	value, _ := reader.ReadString('\n')
	value = strings.TrimSpace(value)
	if value == "" {
		return fallback
	}
	return value
}

func confirm(reader *bufio.Reader, label string) bool {
	fmt.Printf("%s [y/N]: ", label)
	value, _ := reader.ReadString('\n')
	value = strings.ToLower(strings.TrimSpace(value))
	return value == "y" || value == "yes"
}

func pause(opts options) {
	if opts.noPause || !isTerminal() {
		return
	}
	fmt.Print("\nPress Enter to close ...")
	_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
}

func fail(message string, wait bool) {
	fmt.Fprintln(os.Stderr, "Error:", message)
	if wait {
		fmt.Print("\nPress Enter to close ...")
		_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
	}
	os.Exit(1)
}
