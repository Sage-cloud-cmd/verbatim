'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

require('../popup-platforms.js');

const platforms = globalThis.vtPopupPlatforms;

test('popup detects current video pages for all four supported platforms', () => {
  assert.equal(platforms.currentPagePlatform('https://www.youtube.com/watch?v=iOiHcbwt0Ns'), 'youtube');
  assert.equal(platforms.currentPagePlatform('https://www.bilibili.com/video/BV1DAgS6SEga/?spm_id_from=333'), 'bilibili');
  assert.equal(platforms.currentPagePlatform('https://m.bilibili.com/video/av170001?p=2'), 'bilibili');
  assert.equal(platforms.currentPagePlatform('https://www.douyin.com/video/7671245307723762979'), 'douyin');
  assert.equal(platforms.currentPagePlatform('https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/v_698c6dd8e4b0694c5b8868be?product_id=x'), 'xiaoe');
});

test('popup rejects non-video and lookalike current pages', () => {
  assert.equal(platforms.currentPagePlatform('https://www.youtube.com/'), '');
  assert.equal(platforms.currentPagePlatform('https://www.bilibili.com/read/cv123'), '');
  assert.equal(platforms.currentPagePlatform('https://space.bilibili.com/123'), '');
  assert.equal(platforms.currentPagePlatform('https://v.douyin.com/AbCdE12/'), '');
  assert.equal(platforms.currentPagePlatform('https://www.bilibili.com.evil.test/video/BV1DAgS6SEga'), '');
  assert.equal(platforms.currentPagePlatform('https://h5.xet.pomoho.com/p/course/video/v_698c6dd8e4b0694c5b8868be'), '');
  assert.equal(platforms.currentPagePlatform('https://appezrn4igg1968.h5.xet.pomoho.com/p/course/ecourse/course_39WEKNdE47BQgPKkkDBtAoIejU5'), '');
  assert.equal(platforms.currentPagePlatform('https://appezrn4igg1968.h5.xet.pomoho.com.evil.test/p/course/video/v_698c6dd8e4b0694c5b8868be'), '');
});

test('popup paste routing covers all four platforms with one definition', () => {
  const youtube = platforms.extractPlatformURL('视频 https://youtu.be/iOiHcbwt0Ns。');
  const bilibili = platforms.extractPlatformURL('视频 https://b23.tv/AbCdE12。');
  const douyin = platforms.extractPlatformURL('分享 https://v.douyin.com/YCCJc_wqrDU/ 复制打开');
  const xiaoe = platforms.extractPlatformURL('课程 https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/v_698c6dd8e4b0694c5b8868be?product_id=x');
  assert.equal(platforms.platformForURL(youtube), 'youtube');
  assert.equal(platforms.platformForURL(bilibili), 'bilibili');
  assert.equal(platforms.platformForURL(douyin), 'douyin');
  assert.equal(platforms.platformForURL(xiaoe), 'xiaoe');
  assert.equal(platforms.meta('youtube').startMessage, 'VT_YOUTUBE_START');
  assert.equal(platforms.meta('bilibili').startMessage, 'VT_BILIBILI_START');
  assert.equal(platforms.meta('douyin').startMessage, 'VT_DOUYIN_START');
  assert.equal(platforms.meta('xiaoe').startMessage, 'VT_XIAOE_START');
});

test('popup video keys ignore tracking variants but preserve Bilibili parts', () => {
  assert.equal(
    platforms.videoKey('https://www.youtube.com/watch?v=iOiHcbwt0Ns&t=20'),
    platforms.videoKey('https://youtu.be/iOiHcbwt0Ns?si=tracking'),
  );
  assert.equal(
    platforms.videoKey('https://www.bilibili.com/video/BV1DAgS6SEga?p=2&spm_id_from=333'),
    platforms.videoKey('https://m.bilibili.com/video/bv1dags6sega?vd_source=x&p=2'),
  );
  assert.notEqual(
    platforms.videoKey('https://www.bilibili.com/video/BV1DAgS6SEga?p=1'),
    platforms.videoKey('https://www.bilibili.com/video/BV1DAgS6SEga?p=2'),
  );
  assert.equal(
    platforms.videoKey('https://www.douyin.com/video/7671245307723762979?previous_page=app'),
    'douyin:7671245307723762979',
  );
  assert.equal(
    platforms.videoKey('https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/v_698c6dd8e4b0694c5b8868be?product_id=one'),
    platforms.videoKey('https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/v_698c6dd8e4b0694c5b8868be?product_id=two'),
  );
});
