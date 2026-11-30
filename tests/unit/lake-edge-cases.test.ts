import { describe, expect, it } from "vitest";
import { s3Settings } from "@/lib/lake/env";
import { eventSources } from "@/lib/lake/writer";

/**
 * Edge cases of the lake's pure parsing and settings, pinned before their functions were split into
 * steps (issues #52 and #62): the body is agent-supplied, and the settings decide where data goes.
 */

describe("eventSources at the edges", () => {
  it("does not take a top-level string value spelled events for the key", () => {
    expect(eventSources('{"a":"events","events":[1]}')).toEqual(["1"]);
  });

  it("allows whitespace around the colon, the brackets and the elements", () => {
    expect(eventSources('{ "events" :\n [ 1 ,\t2 ] }')).toEqual(["1", "2"]);
  });

  it("keeps a top-level events array when a later nested one exists", () => {
    expect(eventSources('{"events":[1],"x":{"events":[9]}}')).toEqual(["1"]);
  });

  it("ignores an events key inside a top-level array", () => {
    expect(eventSources('[{"events":[1]}]')).toBeNull();
    expect(eventSources('["events",1]')).toBeNull();
  });

  // eventSources must agree with JSON.parse on which array is the events, or the lake archives
  // one list while detection ran on another (found 2026-11-30).
  it("lets the last events key win, as JSON.parse does, even when its value is not an array", () => {
    const raw = '{"events":[1],"events":null}';
    expect(JSON.parse(raw).events).toBeNull();
    expect(eventSources(raw)).toBeNull();
  });

  it("reads an escaped events key as the events key, as JSON.parse does", () => {
    const raw = '{"events":[{"type":"a"}],"\\u0065vents":[{"type":"b"}]}';
    expect(JSON.parse(raw).events).toEqual([{ type: "b" }]);
    expect(eventSources(raw)).toEqual(['{"type":"b"}']);
  });

  it("does not take an escaped value spelled events for the key", () => {
    expect(eventSources('{"events":[1],"kind":"\\u0065vents"}')).toEqual(["1"]);
  });

  it("keeps literals, nested arrays and escaped quotes as their exact text", () => {
    expect(eventSources('{"events":[true,null,-1.5e3,[1,[2]],"a\\"b"]}')).toEqual(["true", "null", "-1.5e3", "[1,[2]]", '"a\\"b"']);
  });
});

describe("s3Settings", () => {
  it("defaults the region and the prefix, and leaves an empty endpoint unset", () => {
    expect(s3Settings({ LAKE_S3_BUCKET: "b", LAKE_S3_ENDPOINT: "" })).toEqual({
      bucket: "b",
      endpoint: undefined,
      region: "us-east-1",
      prefix: "",
      forcePathStyle: false,
      accessKeyId: undefined,
      secretAccessKey: undefined,
    });
  });

  it("uses path-style addressing for a custom endpoint unless told not to, and when told to", () => {
    const endpoint = { LAKE_S3_BUCKET: "b", LAKE_S3_ENDPOINT: "http://minio:9000" };
    expect(s3Settings(endpoint).forcePathStyle).toBe(true);
    expect(s3Settings({ ...endpoint, LAKE_S3_FORCE_PATH_STYLE: "" }).forcePathStyle).toBe(true);
    expect(s3Settings({ ...endpoint, LAKE_S3_FORCE_PATH_STYLE: "false" }).forcePathStyle).toBe(false);
    expect(s3Settings({ LAKE_S3_BUCKET: "b", LAKE_S3_FORCE_PATH_STYLE: "true" }).forcePathStyle).toBe(true);
  });

  it("takes a region, a prefix and both halves of a credential pair as given", () => {
    const s = s3Settings({ LAKE_S3_REGION: "eu-west-3", LAKE_S3_PREFIX: "lake", LAKE_S3_ACCESS_KEY_ID: "k", LAKE_S3_SECRET_ACCESS_KEY: "s" });
    expect(s).toMatchObject({ bucket: "", region: "eu-west-3", prefix: "lake", accessKeyId: "k", secretAccessKey: "s" });
  });

  it("treats an empty credential as unset, so an empty half is still half a pair", () => {
    expect(() => s3Settings({ LAKE_S3_ACCESS_KEY_ID: "k", LAKE_S3_SECRET_ACCESS_KEY: "" })).toThrow(
      "LAKE_S3_ACCESS_KEY_ID and LAKE_S3_SECRET_ACCESS_KEY must be set together",
    );
    expect(s3Settings({ LAKE_S3_ACCESS_KEY_ID: "", LAKE_S3_SECRET_ACCESS_KEY: "" }).accessKeyId).toBeUndefined();
  });

  it("quotes a wrong path-style value in its refusal", () => {
    expect(() => s3Settings({ LAKE_S3_FORCE_PATH_STYLE: "TRUE" })).toThrow('LAKE_S3_FORCE_PATH_STYLE must be "true" or "false", got "TRUE"');
  });
});
