import { pathToFileURL } from 'node:url';
import yargs from 'yargs/yargs';

export function createCli(args) {
    return yargs(args)
        .scriptName('kafdrop-find')
        .parserConfiguration({ 'duplicate-arguments-array': false })
        .usage('$0 <text-to-search> [options]')
        .command('$0 <textToSearch>', 'Search message bodies backwards through a Kafka topic.', (cli) => cli
            .positional('textToSearch', { type: 'string', description: 'Literal, case-sensitive text to search for.' }))
        .option('debug', { alias: 'd', type: 'boolean', default: false,
            description: 'Show the browser and write diagnostic output to stderr.' })
        .option('partition', { alias: 'p', type: 'number', default: 0,
            description: 'Partition to search.' })
        .option('allPartitions', { alias: 'a', type: 'number',
            description: 'Search this many partitions, starting at 0. Ignores partition and offsets.' })
        .option('maxCount', { alias: 'c', type: 'number', default: 1000,
            description: 'Maximum offset span per partition. Ignored when both offsets are set.' })
        .option('startOffset', { alias: 's', type: 'number',
            description: 'Exclusive upper offset boundary. Defaults to the partition end offset.' })
        .option('endOffset', { alias: 'e', type: 'number',
            description: 'Inclusive lower offset boundary. Defaults to startOffset minus maxCount.' })
        .option('kafkaUrl', { alias: 'u', type: 'string', default: 'http://my-cool-kafdrop-server.com',
            description: 'Kafdrop HTTP(S) base URL, including any context path.' })
        .option('topic', { alias: 't', type: 'string', default: 'my-cool-kafka-topic',
            description: 'Kafka topic to search.' })
        .option('format', { alias: 'f', type: 'string', default: 'DEFAULT',
            description: 'Kafdrop message format, for example DEFAULT or AVRO.' })
        .check((argv) => {
            for (const name of ['partition', 'allPartitions', 'maxCount', 'startOffset', 'endOffset']) {
                const value = argv[name];
                const minimum = ['allPartitions', 'maxCount'].includes(name) ? 1 : 0;
                if (value !== undefined && (!Number.isSafeInteger(value) || value < minimum)) {
                    throw new Error(`--${name} must be a safe integer greater than or equal to ${minimum}.`);
                }
            }
            if (argv.allPartitions === undefined && argv.startOffset !== undefined
                && argv.endOffset !== undefined && argv.startOffset < argv.endOffset) {
                throw new Error('--startOffset must be greater than or equal to --endOffset.');
            }
            let url;
            try {
                url = new URL(argv.kafkaUrl);
            } catch {
                throw new Error('--kafkaUrl must be a valid HTTP(S) URL.');
            }
            if (!['http:', 'https:'].includes(url.protocol)) {
                throw new Error('--kafkaUrl must be a valid HTTP(S) URL.');
            }
            if (!argv.textToSearch?.length || !argv.topic.trim() || !argv.format.trim()) {
                throw new Error('Search text, topic, and format must not be empty.');
            }
            return true;
        })
        .strict()
        .help().alias('help', 'h')
        .version(false)
        .wrap(null);
}

export function messageUrl(options, partition, offset, count) {
    const url = new URL(options.kafkaUrl);
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/topic/${encodeURIComponent(options.topic)}/messages`;
    url.search = new URLSearchParams({ partition, offset, count, keyFormat: 'DEFAULT', format: options.format }).toString();
    url.hash = '';
    return url.href;
}

async function navigate(page, url) {
    const response = await page.goto(url, { waitUntil: 'load' });
    if (!response?.ok()) {
        throw new Error(`Kafdrop returned HTTP ${response?.status() ?? 'unknown'} for ${url}`);
    }
}

export async function search(options, { launch, output = console.log, diagnostic = console.error } = {}) {
    if (!launch) {
        const { default: puppeteer } = await import('puppeteer');
        launch = (settings) => puppeteer.launch(settings);
    }
    const browser = await launch({ headless: !options.debug });
    try {
        const page = await browser.newPage();
        page.setDefaultNavigationTimeout(30000);
        const firstPartition = options.allPartitions === undefined ? options.partition : 0;
        const lastPartition = options.allPartitions === undefined ? options.partition : options.allPartitions - 1;

        for (let partition = firstPartition; partition <= lastPartition; partition++) {
            await navigate(page, messageUrl(options, partition, 0, 1));
            const bounds = await page.evaluate(() => ({
                first: document.querySelector('#firstOffset')?.textContent.trim(),
                last: document.querySelector('#lastOffset')?.textContent.trim()
            }));
            const first = Number(bounds.first);
            const last = Number(bounds.last);
            if (!/^\d+$/.test(bounds.first ?? '') || !/^\d+$/.test(bounds.last ?? '')
                || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first > last) {
                throw new Error(`Cannot read offset bounds for partition ${partition}. Check the Kafdrop URL and page layout.`);
            }

            const start = options.allPartitions === undefined ? options.startOffset : undefined;
            const end = options.allPartitions === undefined ? options.endOffset : undefined;
            let upper = Math.min(start ?? last, last);
            const lower = Math.max(first, end ?? upper - options.maxCount);
            if (options.debug) {
                diagnostic(`Partition ${partition}: searching offsets [${lower}, ${upper}) for ${JSON.stringify(options.textToSearch)}`);
            }

            while (upper > lower) {
                const offset = Math.max(lower, upper - 100);
                await navigate(page, messageUrl(options, partition, offset, upper - offset));
                // Pass search text as data: quotes and XPath-like strings remain literal.
                const matches = await page.$$eval('.message-detail', (messages, text) => messages.flatMap((message) => {
                    const body = message.querySelector('pre');
                    if (!body?.textContent.includes(text)) return [];
                    const label = [...message.querySelectorAll('span')]
                        .find((span) => span.textContent.trim() === 'Offset:');
                    const match = label?.nextSibling?.textContent.match(/^\s*(\d+)/);
                    if (!match) throw new Error('Cannot read the offset of a matching Kafdrop message.');
                    return [{ offset: Number(match[1]), data: body.textContent }];
                }), options.textToSearch);

                for (const match of matches.sort((a, b) => b.offset - a.offset)) {
                    // Kafka can return records beyond a requested span when offsets have gaps.
                    if (match.offset >= offset && match.offset < upper) {
                        output(`----- ${partition}:${match.offset} ${messageUrl(options, partition, match.offset, 1)}\n${match.data}\n`);
                    }
                }
                upper = offset;
            }
        }
    } finally {
        await browser.close();
    }
}

export async function main(args = process.argv.slice(2)) {
    if (args.length === 0) {
        createCli(['--help']).parseSync();
        return;
    }
    const options = createCli(args).parseSync();
    if (!options.help) await search(options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
