import { themes as prismThemes } from 'prism-react-renderer';
import type { Config, PluginModule } from '@docusaurus/types';
import type { BlogContent } from '@docusaurus/plugin-content-blog';
import type * as Preset from '@docusaurus/preset-classic';
import { navbar } from './configs/navbar';

// This runs in Node.js - Don't use client-side code here (browser APIs, JSX...)

const recentBlogPostsPlugin: PluginModule = () => ({
  name: 'recent-blog-posts',
  allContentLoaded({ allContent, actions }) {
    const blogContent = allContent['docusaurus-plugin-content-blog']?.default as
      | BlogContent
      | undefined;

    actions.setGlobalData({
      posts: (blogContent?.blogPosts ?? [])
        .filter((post) => !post.metadata.unlisted)
        .slice(0, 6)
        .map((post) => ({
          id: post.id,
          permalink: post.metadata.permalink,
          title: post.metadata.title,
          description: post.metadata.description,
          date: post.metadata.date.toISOString(),
          readingTime: post.metadata.readingTime,
          frontMatter: {
            image:
              typeof post.metadata.frontMatter.image === 'string'
                ? post.metadata.frontMatter.image
                : undefined,
          },
          tags: post.metadata.tags.map((tag) => ({ label: tag.label })),
        })),
    });
  },
});

const config: Config = {
  title: 'jaspernote',
  tagline: 'jasper learn note',
  // 使用自定义的技术博客 Logo 作为站点图标
  favicon: 'img/jaspernote-logo.svg',
  url: 'https://jaspercliff.github.io',
  baseUrl: '/jaspernote/',
  // Future flags, see https://docusaurus.io/docs/api/docusaurus-config#future
  future: {
    v4: true, // Improve compatibility with the upcoming Docusaurus v4
  },
  themes: ['@docusaurus/theme-mermaid'],
  // 为了让 Mermaid 代码块在 Markdown 中正常运行，
  // 你还需要通过这个设置来启用 Remark 插件
  markdown: {
    mermaid: true,
  },
  // Set the production url of your site here

  // GitHub pages deployment config.
  // If you aren't using GitHub pages, you don't need these.
  organizationName: 'jaspercliff', // Usually your GitHub org/user name.
  projectName: 'jaspernote', // Usually your repo name.

  onBrokenLinks: 'warn',//temp

  // Even if you don't use internationalization, you can use this field to set
  // useful metadata like html lang. For example, if your site is Chinese, you
  // may want to replace "en" with "zh-Hans".
  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  plugins: [recentBlogPostsPlugin],
  presets: [
    [
      'classic',
      {
        docs: {
          sidebarPath: './configs/sidebars.ts',
          // Please change this to your repo.
          // Remove this to remove the "edit this page" links.
          editUrl:
            'https://github.com/facebook/docusaurus/tree/main/packages/create-docusaurus/templates/shared/',
        },
        blog: {
          showReadingTime: true,
          feedOptions: {
            type: ['rss', 'atom'],
            xslt: true,
          },
          // Please change this to your repo.
          // Remove this to remove the "edit this page" links.
          editUrl:
            'https://github.com/facebook/docusaurus/tree/main/packages/create-docusaurus/templates/shared/',
          // Useful options to enforce blogging best practices
          onInlineTags: 'warn',
          onInlineAuthors: 'warn',
          onUntruncatedBlogPosts: 'warn',
        },
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    // 博客在社交平台展示时使用的预览图
    image: 'img/jaspernote-logo.svg',
    colorMode: {
      respectPrefersColorScheme: true,
    },
    navbar,
    docs: {
      sidebar: {
        hideable: true,
        autoCollapseCategories: true, //折叠所有的同级类别
      },
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: 'Community',
          items: [
            {
              label: 'Stack Overflow',
              href: 'https://stackoverflow.com/questions/tagged/docusaurus',
            },
            {
              label: 'Discord',
              href: 'https://discordapp.com/invite/docusaurus',
            },
            {
              label: 'X',
              href: 'https://x.com/docusaurus',
            },
          ],
        },
        {
          title: 'More',
          items: [
            {
              label: 'Blog',
              to: '/blog',
            },
            {
              label: 'GitHub',
              href: 'https://github.com/facebook/docusaurus',
            },
          ],
        },
      ],
      copyright: `Copyright © ${new Date().getFullYear()} My Project, Inc. Built with Docusaurus.`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['java','lua'],// 代码块语法高亮
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
