# Development

This page covers running the unit tests, generating coverage reports, and where to report issues for this package.

## Testing

### Running unit tests

To run unit tests (using the 'brittle-bare' runner):

```sh
npm run test:unit
```

### Test coverage

To generate a unit test coverage report (using 'brittle' and 'istanbul'):

```sh
npm run coverage:unit
```

Or simply:

```sh
npm run coverage
```

The HTML report is written to `coverage/html/index.html`; open it in your browser to view the detailed report. `coverage/unit/` holds the raw coverage data the report is built from.

## Reporting issues

* GitHub Repo: [tetherto/qvac](https://github.com/tetherto/qvac/tree/main/packages/decoder-audio)

*For questions or issues, please open an issue on the GitHub repository.*
