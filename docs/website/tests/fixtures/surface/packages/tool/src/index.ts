import { Argument, Command, Option } from 'commander'

const program = new Command().name('tool').description('A tool.').version('1.0.0')

const serve = program
  .command('serve')
  .description('Starts a server.')
  .argument('<file>', 'The file to serve.')
  .argument('[extras...]', 'Other files.')
  .option('-p, --port <number>', 'The port.', '8080')
  .option('--origin <origin>', 'A trusted origin.', (value: string, all: string[]) => [...all, value], [])
  .option('--no-cache', 'Turns the cache off.')
  .addOption(new Option('--mode <mode>', 'How it runs.').choices(['fast', 'safe']).makeOptionMandatory())
  .addOption(new Option('--secret <text>', 'Internal.').hideHelp())
  .action(() => {
    throw new Error('the command ran')
  })
serve.command('old').description('Deprecated: use `serve`.').action(() => undefined)

const store = program.command('store').description('Files on disk.')
store.command('list', { isDefault: true }).description('Lists the files.').action(() => undefined)
store.command('remove').description('Removes a file.').addArgument(new Argument('<kind>', 'What to remove.').choices(['all', 'one'])).action(() => undefined)

program.command('debug', { hidden: true }).description('Internal.').action(() => undefined)

program.parse()
