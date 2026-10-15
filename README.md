# kafdrop-find

[![Licence](https://img.shields.io/github/license/aldise/kafdrop-find)](https://github.com/aldise/kafdrop-find/blob/main/LICENSE)
[![Tests](https://github.com/aldise/kafdrop-find/actions/workflows/test.yml/badge.svg)](https://github.com/aldise/kafdrop-find/actions/workflows/test.yml)
[![Known Vulnerabilities](https://snyk.io/test/github/aldise/kafdrop-find/badge.svg?targetFile=package.json)](https://snyk.io/test/github/aldise/kafdrop-find?targetFile=package.json)
[![Stand With Ukraine](https://raw.githubusercontent.com/vshymanskyy/StandWithUkraine/main/badges/StandWithUkraine.svg)](https://stand-with-ukraine.pp.ua)

A [Node.js](https://nodejs.org) CLI for finding text in [Kafdrop](https://github.com/obsidiandynamics/kafdrop) message bodies.
It uses [Puppeteer](https://pptr.dev/) to browse Kafdrop when direct access to Kafka is unavailable.

Searches are literal and case-sensitive. Each match prints its partition, offset, direct Kafdrop URL, and message body.
Partitions are visited in numerical order; messages within each partition are searched from newer offsets to older ones.

## Requirements

- Node.js 22.12.0 or newer
- Access to a Kafdrop server's message pages.
- Chrome for Testing, downloaded automatically when installing Puppeteer. See Puppeteer's [system requirements](https://pptr.dev/guides/system-requirements) for supported platforms and Linux dependencies.

The project uses ES modules. Its dependency lockfile is tracked for reproducible installs.

## Usage

Install the locked dependencies and search:

```sh
npm ci
npm start -- my-message-text -u http://my-cool-kafdrop-server.com -t my-cool-kafka-topic
```

You can also launch the script directly:

```sh
node kafdrop-find.js my-message-text -u http://my-cool-kafdrop-server.com -t my-cool-kafka-topic
```

Run without arguments or with `--help` to display help. Help does not launch Chrome.
On Windows, use `npm.cmd` if PowerShell's execution policy blocks `npm.ps1`.

### Options

| Option            | Short name | Description                                                                                           | Default                                                           |
|-------------------|------------|-------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------|
| `--debug`         | `-d`       | Show the browser and write diagnostics to stderr.                                                     | `false`                                                           |
| `--partition`     | `-p`       | Partition to search.                                                                                  | `0`                                                               |
| `--allPartitions` | `-a`       | Number of partitions to search, starting at `0`. Ignores `partition`, `startOffset`, and `endOffset`. | Unset                                                             |
| `--maxCount`      | `-c`       | Maximum offset span to search in each partition. Ignored when both offsets are set.                   | `1000`                                                            |
| `--startOffset`   | `-s`       | Exclusive upper offset boundary, capped at the partition end offset.                                  | Partition end offset                                              |
| `--endOffset`     | `-e`       | Inclusive lower offset boundary, clamped to the earliest retained offset.                             | `startOffset - maxCount`, clamped to the earliest retained offset |
| `--kafkaUrl`      | `-u`       | Kafdrop HTTP(S) base URL. Context paths such as `https://example.com/kafdrop` are supported.          | `http://my-cool-kafdrop-server.com`                               |
| `--topic`         | `-t`       | Kafka topic to search.                                                                                | `my-cool-kafka-topic`                                             |
| `--format`        | `-f`       | Message format supported by your Kafdrop server, for example `DEFAULT` or `AVRO`.                     | `DEFAULT`                                                         |
| `--help`          | `-h`       | Display usage information.                                                                            |                                                                   |

Partition numbers and offsets must be nonnegative safe integers. `allPartitions` and `maxCount` must be positive safe integers.
For single-partition searches, `startOffset` must be at least `endOffset`; equal boundaries produce no results.

Kafdrop's displayed last offset is the next offset after the partition's messages. A search with `-s 100 -e 90` therefore searches offsets **90 through 99**.
`-s 1 -e 0` searches only offset `0`. Empty partitions produce no results.
Kafka retention and compaction can leave gaps, so an offset span of 1000 may contain fewer than 1000 messages.
The script requests batches of at most 100 messages and filters results to the requested offset boundaries.

### Examples

Search the most recent 1000 offsets in each of partitions `0`, `1`, `2`, and `3`:

```sh
node kafdrop-find.js my-message-text -a 4 -u http://my-cool-kafdrop-server.com -t my-cool-kafka-topic
```

Search a specific offset range in partition `1`, with AVRO decoding:

```sh
node kafdrop-find.js my-message-text -p 1 -s 100 -e 50 -f AVRO -u http://my-cool-kafdrop-server.com -t my-cool-kafka-topic
```

Example output:

```text
----- 1:51 http://my-cool-kafdrop-server.com/topic/my-cool-kafka-topic/messages?partition=1&offset=51&count=1&keyFormat=DEFAULT&format=DEFAULT
{"id":"24c92229-b4f8-48c1-9f94-2c981eeb98ca","someAttribute":"my-message-text"}
```

Use your shell's quoting rules when the search text contains spaces or quotation marks. For example, in PowerShell:

```powershell
$text = '"someAttribute":"my-message-text"'
node kafdrop-find.js $text -u http://my-cool-kafdrop-server.com -t my-cool-kafka-topic
```

Quotes and other punctuation are treated as literal text. No regular expression or XPath escaping is required.

### Errors and browser behavior

The browser closes when the search finishes, including in debug mode and after errors.
Invalid arguments, HTTP errors, unreadable Kafdrop pages, and navigation failures return a nonzero exit status.
Page navigation times out after 30 seconds. Debug diagnostics go to stderr so stdout contains only matches.

The script expects Kafdrop's `firstOffset`/`lastOffset` elements and message-detail layout.
Login pages and customized layouts may require additional integration; the CLI does not provide an interactive sign-in flow.

## Development

```sh
npm ci
npm test
npm audit
```

Tests use Node.js's built-in test runner, a local HTTP fixture, and real headless Chrome.
They cover CLI validation, literal text matching, offset boundaries, pagination, retained and compacted offsets,
multiple partitions, direct result URLs, error exit codes, and browser cleanup. No Kafka or Kafdrop server is required.
GitHub Actions runs the suite on Windows with Node.js 22.12 and 24.
