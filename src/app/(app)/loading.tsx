export default function Loading() {
  return (
    <section className="page" aria-labelledby="loading-heading" aria-busy="true">
      <h1 id="loading-heading">화면 불러오는 중</h1>
      <p role="status">요청한 화면을 준비하고 있습니다. 잠시 기다려 주세요.</p>
      <div className="loading-placeholder" aria-hidden="true">
        <div className="skeleton skeleton-title" />
        <div className="skeleton" />
        <div className="skeleton" />
        <div className="skeleton" />
      </div>
    </section>
  );
}
