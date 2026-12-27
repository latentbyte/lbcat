package cmd

import (
	"fmt"

	"github.com/latentbyte/lbcat/backend/browser-control/internal/usage"
	"github.com/spf13/cobra"
)

const usageLong = `Anonymous usage counts are off by default. When on, the CLI tells Latent Byte,
at most once a day, that it was used, and counts each completed command. It
sends the product, the platform (cli), the event name and the CLI version. The
request carries no ids, and its body holds nothing else: no account, device id,
command arguments, page content or timestamp. Nothing is queued while off; a
failed send is dropped and never retried.

DO_NOT_TRACK or CI set to any non-empty value means nothing is ever sent, even
when the setting is on.

  browser-control usage on      turn counts on (writes ~/.config/browser-control/config.json)
  browser-control usage off     turn counts off
  browser-control usage status  show the current setting`

var usageCmd = &cobra.Command{
	Use:       "usage [on|off|status]",
	Short:     "Show or change anonymous usage counts (off by default)",
	Long:      usageLong,
	Args:      cobra.MatchAll(cobra.MaximumNArgs(1), cobra.OnlyValidArgs),
	ValidArgs: []string{"on", "off", "status"},
	RunE: func(cmd *cobra.Command, args []string) error {
		reporter := usage.New()
		if len(args) == 1 && args[0] != "status" {
			if err := usage.SetEnabled(reporter.ConfigPath, args[0] == "on"); err != nil {
				return fmt.Errorf("write %s: %w", reporter.ConfigPath, err)
			}
		}
		fmt.Fprintf(cmd.OutOrStdout(), "usage counts: %s\n", reporter.Status())
		return nil
	},
}

func init() {
	rootCmd.AddCommand(usageCmd)
}

// uncountedCommands are the top-level commands that never count as a completed command: the
// setting itself, shell plumbing, and daemon lifecycle, which scripts and installs run unattended
var uncountedCommands = map[string]bool{
	"usage": true, "help": true, "completion": true, "daemon": true,
}

// reportUsage counts a user-visible run: app-active whatever the outcome, command-completed only
// when it succeeded
func reportUsage(executed *cobra.Command, reporter *usage.Reporter, succeeded bool) {
	if countsAsCommand(executed) {
		reporter.Report(succeeded)
	}
}

// countsAsCommand leaves out help screens (the --help flag, or a group command with no action of its own)
// and cobra's hidden shell-completion commands, which every Tab press runs
func countsAsCommand(executed *cobra.Command) bool {
	if executed == nil || executed.Hidden || !executed.Runnable() || executed.Annotations[groupAnnotation] != "" ||
		executed.Flags().Changed("help") {
		return false
	}
	path := executed
	for path.HasParent() && path.Parent().HasParent() {
		path = path.Parent()
	}
	return !uncountedCommands[path.Name()]
}
