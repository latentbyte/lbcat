package cmd

import (
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/cli"
	"github.com/latentbyte/lbcat/backend/browser-control/internal/usage"
	"github.com/latentbyte/lbcat/backend/browser-control/pkg/browsercontrol"
	"github.com/latentbyte/lbcat/backend/browser-control/pkg/browsercontrol/model"
	"github.com/spf13/cobra"
)

var (
	flagBrowser     string
	flagJSON        bool
	flagSession     string
	flagPersonalTab int
)

var rootCmd = &cobra.Command{
	Use:   "browser-control",
	Short: "CLI for Browser Control by Latent Byte",
	Long: `browser-control communicates with LBcat through a local daemon
(browser-control-daemon) to manage userscripts, inspect tabs, read page
content, and execute JavaScript in browser tabs.

Anonymous usage counts are off by default; see "browser-control usage --help".`,
	SilenceUsage: true,
}

// Execute runs the root command.
func Execute() error {
	// cobra prints a failed command as "Error: <message>", and the message can be page text (a thrown error)
	if rootCmd.ErrOrStderr() == os.Stderr {
		rootCmd.SetErr(termSafeWriter{stderr{}})
	}
	// cobra adds completion during execution, too late for strictGroups
	rootCmd.InitDefaultCompletionCmd()
	strictGroups(rootCmd)
	executed, err := rootCmd.ExecuteC()
	reportUsage(executed, usage.New(), err == nil)
	if hint := errorHint(err); hint != "" {
		fmt.Fprintln(os.Stderr, "hint: "+hint)
	}
	return err
}

// groupAnnotation marks a command that only holds subcommands
const groupAnnotation = "lbcat/group"

// strictGroups makes a mistyped subcommand fail. Cobra prints help and exits 0 for a group with no action of
// its own, so a script would read the typo as success. A bare group still prints its help
func strictGroups(parent *cobra.Command) {
	for _, command := range parent.Commands() {
		if command.HasSubCommands() && !command.Runnable() {
			// "<group> help [command]" keeps working as it did before the group could reject arguments
			command.Args = func(cmd *cobra.Command, args []string) error {
				if len(args) > 0 && args[0] == "help" {
					return nil
				}
				return cobra.NoArgs(cmd, args)
			}
			command.RunE = func(cmd *cobra.Command, args []string) error {
				if len(args) > 1 {
					if child, _, err := cmd.Find(args[1:]); err == nil {
						return child.Help()
					}
				}
				return cmd.Help()
			}
			if command.Annotations == nil {
				command.Annotations = map[string]string{}
			}
			command.Annotations[groupAnnotation] = "true"
		}
		strictGroups(command)
	}
}

// noBrowsersHint is the next step when the daemon has no browser connection yet
const noBrowsersHint = "open a browser with LBcat enabled; in LBcat Settings, Browser Control shows the state and a Retry button. " +
	"Run `browser-control doctor` to check the setup"

// domainBlockedHint is the next step when LBcat domain rules refuse a page; the agent must not retry
const domainBlockedHint = "edit Domain rules in LBcat options, or allow it from the LBcat popup"

// errorHint names the next step for errors a new user hits before setup is complete, or for a page
// the user's domain rules block
func errorHint(err error) string {
	if errors.Is(err, browsercontrol.ErrNoBrowsers) {
		return noBrowsersHint
	}
	var commandError *cli.CommandError
	if errors.As(err, &commandError) && commandError.Code == "DOMAIN_BLOCKED" {
		return domainBlockedHint
	}
	return ""
}

// sessionHandle splits --session or BROWSER_CONTROL_SESSION; `session begin` prints
// "<browser>:<id>" so later commands route to the owning browser without --browser
func sessionHandle() (browser, id string) {
	value := flagSession
	if value == "" {
		value = os.Getenv("BROWSER_CONTROL_SESSION")
	}
	if browser, id, ok := strings.Cut(value, ":"); ok {
		return browser, id
	}
	return "", value
}

func sessionFromFlag() string {
	_, id := sessionHandle()
	return id
}

// connectBrowser waits briefly for the selected browser, or any browser, to register
func connectBrowser() (*cli.Client, error) {
	return cli.ConnectBrowser(browserReady)
}

// browserReady reports whether resolveBrowser can stop waiting on these browsers
func browserReady(browsers []string) bool {
	requested := browserSelection()
	if requested == "" {
		return len(browsers) > 0
	}
	id, err := browsercontrol.ResolveBrowserAlias(requested, browsers)
	return err != nil || slices.Contains(browsers, id)
}

func connectScoped() (*cli.Client, error) {
	c, err := connectBrowser()
	if err != nil {
		return nil, err
	}
	c.SessionID = sessionFromFlag()
	c.PersonalTabID = flagPersonalTab
	c.NotifyMissingWindow = true
	return c, nil
}

func init() {
	rootCmd.PersistentFlags().StringVar(&flagSession, "session", "", "agent task session handle from session begin, e.g. zen:ab12cd34 (defaults to BROWSER_CONTROL_SESSION)")
	rootCmd.PersistentFlags().IntVar(&flagPersonalTab, "personal-tab", 0, "explicit permission for this exact personal tab ID")
	rootCmd.PersistentFlags().StringVar(&flagBrowser, "browser", "",
		"target browser: connection ID (zen-01) or browser name (zen) when only one is connected; defaults to BROWSER_CONTROL_BROWSER, then the --session handle's browser")
	rootCmd.PersistentFlags().BoolVar(&flagJSON, "json", false,
		"output in JSON format")
}

// browserSelection is --browser, BROWSER_CONTROL_BROWSER, or the session handle's browser:
// an exact ID or a browser name
func browserSelection() string {
	if flagBrowser != "" {
		return flagBrowser
	}
	if browser := os.Getenv("BROWSER_CONTROL_BROWSER"); browser != "" {
		return browser
	}
	browser, _ := sessionHandle()
	return browser
}

func browserIDFromFlag() model.BrowserID {
	return model.BrowserID(browserSelection())
}

func browserPeers(peers []string) []string {
	return cli.BrowserPeers(peers)
}

// resolveBrowser picks a browser target: the requested ID or name, else the only connected browser.
func resolveBrowser(peers []string) (string, error) {
	browsers := browserPeers(peers)
	if requested := browserSelection(); requested != "" {
		return browsercontrol.ResolveBrowserAlias(requested, browsers)
	}

	switch len(browsers) {
	case 0:
		return "", browsercontrol.ErrNoBrowsers
	case 1:
		return browsers[0], nil
	default:
		fmt.Fprintf(os.Stderr, "multiple browsers connected: %v\n", browsers)
		return "", fmt.Errorf("specify --browser or BROWSER_CONTROL_BROWSER (e.g., --browser %s)", browsers[0])
	}
}
